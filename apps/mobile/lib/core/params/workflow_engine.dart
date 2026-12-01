// Pure Dart — no Flutter imports. Contract: packages/params/ENGINES.md §7 (EF-PAR-08).
// Twin of apps/api/src/params/engine/workflows.ts: both pass packages/params/vectors/workflows.json
// (RG-PAR-02). The server is the authority; this engine anticipates the transitions offline.
// No species, no country, no I/O: a resolved `workflow` object and a caller-provided context.
import 'dart:convert';
import 'dart:developer' as developer;

import 'expr/expression.dart';

const int kWorkflowMaxStates = 100;
const int kWorkflowMaxTransitions = 200;
const int kWorkflowMaxActions = 20;

/// Declarative actions (ENGINES.md §7.3). The engine returns them, never runs them.
const List<String> kWorkflowActionTypes = ['notify', 'create_task', 'set_field', 'emit_event'];

/// Receives an exception raised outside the expression language while a guard was evaluated (never thrown further).
typedef GuardExceptionLogger = void Function(String transition, Object error, StackTrace stack);

/// Default logger: one structured entry in the `dart:developer` log with the call stack (pure Dart, no Flutter
/// import). Revue v8-workflows N3: a systematic defect must be diagnosable.
void logGuardException(String transition, Object error, StackTrace stack) => developer.log(
      jsonEncode({'msg': 'workflow_guard_exception', 'transition': transition, 'error': error.toString()}),
      name: 'workflows',
      level: 1000,
      error: error,
      stackTrace: stack,
    );

/// A structural error of a workflow object: [path] in the object and [code] (ENGINES.md §7.4).
class WorkflowIssue {
  const WorkflowIssue(this.path, this.code);
  final String path;
  final String code;

  Map<String, dynamic> toJson() => {'path': path, 'code': code};
}

/// A transition leaving the current state, with the outcome of its guard.
class TransitionOption {
  const TransitionOption({required this.code, required this.to, required this.allowed, this.reason, this.exprError});
  final String code;
  final String to;
  final bool allowed;

  /// `guard_failed` | `guard_error` when not [allowed].
  final String? reason;

  /// Error code of the expression language when [reason] is `guard_error`.
  final String? exprError;

  Map<String, dynamic> toJson() => {
        'code': code,
        'to': to,
        'allowed': allowed,
        if (reason != null) 'reason': reason,
        if (exprError != null) 'expr_error': exprError,
      };
}

/// Result of [WorkflowEngine.available]: the transitions, or `invalid_workflow` | `unknown_state`.
class AvailableResult {
  const AvailableResult.ok(this.transitions) : error = null;
  const AvailableResult.err(String this.error) : transitions = const [];
  final List<TransitionOption> transitions;
  final String? error;
  bool get ok => error == null;

  Map<String, dynamic> toJson() =>
      ok ? {'ok': true, 'transitions': [for (final t in transitions) t.toJson()]} : {'ok': false, 'error': error};
}

/// Result of [WorkflowEngine.validate]: the target state and the actions, or the first error.
class ValidateResult {
  const ValidateResult.ok(String this.to, this.actions)
      : error = null,
        exprError = null;
  const ValidateResult.err(String this.error, [this.exprError])
      : to = null,
        actions = const [];
  final String? to;
  final List<Map<String, dynamic>> actions;
  final String? error;
  final String? exprError;
  bool get ok => error == null;

  Map<String, dynamic> toJson() => ok
      ? {'ok': true, 'to': to, 'actions': actions}
      : {'ok': false, 'error': error, if (exprError != null) 'expr_error': exprError};
}

abstract final class WorkflowEngine {
  /// snake_case code of 1 to 50 characters [a-z0-9_], checked by hand (same rule in TS, no regex).
  static bool _isSnake(Object? v) {
    if (v is! String || v.isEmpty || v.length > 50) return false;
    for (final c in v.codeUnits) {
      if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c == 95)) return false;
    }
    return true;
  }

  /// `set_field.field`: a column (`status`) or one nested key (`attributes.box`).
  static bool _isFieldPath(Object? v) {
    if (v is! String) return false;
    final parts = v.split('.');
    return parts.length <= 2 && parts.every(_isSnake);
  }

  static bool _isSnakeList(Object? v) => v is List && v.isNotEmpty && v.every(_isSnake);

  /// Absent or JSON null: the optional members `guard` and `actions` treat both alike.
  static bool _absent(Map o, String k) => o[k] == null;

  static void _actionIssues(Object? a, String p, List<WorkflowIssue> out) {
    if (a is! Map) {
      out.add(WorkflowIssue(p, 'action_invalid'));
      return;
    }
    switch (a['type']) {
      case 'notify':
        if (!_isSnake(a['template'])) out.add(WorkflowIssue('$p.template', 'action_param'));
        if (!_absent(a, 'recipients') && !_isSnakeList(a['recipients'])) {
          out.add(WorkflowIssue('$p.recipients', 'action_param'));
        }
      case 'create_task':
        if (!_isSnake(a['task_template'])) out.add(WorkflowIssue('$p.task_template', 'action_param'));
      case 'set_field':
        if (!_isFieldPath(a['field'])) out.add(WorkflowIssue('$p.field', 'action_param'));
        if (!a.containsKey('value')) out.add(WorkflowIssue('$p.value', 'action_param'));
      case 'emit_event':
        if (!_isSnake(a['event'])) out.add(WorkflowIssue('$p.event', 'action_param'));
      default:
        out.add(WorkflowIssue('$p.type', 'action_unknown'));
    }
  }

  /// Structural errors of a workflow object, in a fixed order (ENGINES.md §7.4). Empty: the engine can run it.
  /// Guards are only checked to be strings: their syntax is checked by the studio and reported at evaluation.
  static List<WorkflowIssue> errors(Object? def) {
    if (def is! Map) return const [WorkflowIssue('', 'not_object')];
    final out = <WorkflowIssue>[];
    final states = <String>{};
    final rawStates = def['states'];
    if (rawStates is! List || rawStates.isEmpty || rawStates.length > kWorkflowMaxStates) {
      out.add(const WorkflowIssue('states', 'states_invalid'));
    } else {
      for (var i = 0; i < rawStates.length; i++) {
        final s = rawStates[i];
        if (!_isSnake(s)) {
          out.add(WorkflowIssue('states[$i]', 'state_invalid'));
        } else if (!states.add(s as String)) {
          out.add(WorkflowIssue('states[$i]', 'state_duplicate'));
        }
      }
    }
    final initial = def['initial'];
    if (initial is! String) {
      out.add(const WorkflowIssue('initial', 'initial_missing'));
    } else if (!states.contains(initial)) {
      out.add(const WorkflowIssue('initial', 'initial_unknown'));
    }
    final finals = <String>{};
    final rawFinal = def['final'];
    if (rawFinal is! List || rawFinal.isEmpty) {
      out.add(const WorkflowIssue('final', 'final_invalid'));
    } else {
      for (var i = 0; i < rawFinal.length; i++) {
        final s = rawFinal[i];
        if (s is String && states.contains(s)) {
          finals.add(s);
        } else {
          out.add(WorkflowIssue('final[$i]', 'final_unknown'));
        }
      }
    }
    final transitions = def['transitions'];
    if (transitions is! List || transitions.length > kWorkflowMaxTransitions) {
      out.add(const WorkflowIssue('transitions', 'transitions_invalid'));
      return out;
    }
    final codes = <String>{};
    for (var i = 0; i < transitions.length; i++) {
      final p = 'transitions[$i]';
      final t = transitions[i];
      if (t is! Map) {
        out.add(WorkflowIssue(p, 'transition_invalid'));
        continue;
      }
      if (!_isSnake(t['code'])) {
        out.add(WorkflowIssue('$p.code', 'transition_code_invalid'));
      } else if (!codes.add(t['code'] as String)) {
        out.add(WorkflowIssue('$p.code', 'transition_duplicate'));
      }
      final from = t['from'];
      if (from is! List || from.isEmpty) {
        out.add(WorkflowIssue('$p.from', 'from_invalid'));
      } else {
        for (var j = 0; j < from.length; j++) {
          final s = from[j];
          if (s is! String || !states.contains(s)) {
            out.add(WorkflowIssue('$p.from[$j]', 'from_unknown'));
          } else if (finals.contains(s)) {
            out.add(WorkflowIssue('$p.from[$j]', 'from_final'));
          }
        }
      }
      final to = t['to'];
      if (to is! String || !states.contains(to)) out.add(WorkflowIssue('$p.to', 'to_unknown'));
      if (!_absent(t, 'guard') && t['guard'] is! String) out.add(WorkflowIssue('$p.guard', 'guard_invalid'));
      if (!_absent(t, 'actions')) {
        final actions = t['actions'];
        if (actions is! List || actions.length > kWorkflowMaxActions) {
          out.add(WorkflowIssue('$p.actions', 'actions_invalid'));
        } else {
          for (var j = 0; j < actions.length; j++) {
            _actionIssues(actions[j], '$p.actions[$j]', out);
          }
        }
      }
    }
    return out;
  }

  /// `null` when the guard lets the transition pass; otherwise `''` (guard false) or the expression error code.
  /// Only a boolean `true` passes (EXPRESSIONS.md). An exception outside the language blocks this transition only and
  /// is logged: a stack overflow while parsing is `budget` (as the TS engine's RangeError), anything else `internal`
  /// (ENGINES.md §7.2; revue v8-workflows m5).
  static String? _runGuard(Map t, Map<String, Object?> ctx, GuardExceptionLogger log) {
    final guard = t['guard'];
    if (guard == null) return null;
    final ExprResult r;
    try {
      r = Expressions.evaluate(guard as String, ctx);
    } on StackOverflowError catch (e, st) {
      log(t['code'] as String, e, st);
      return 'budget';
    } catch (e, st) {
      log(t['code'] as String, e, st);
      return 'internal';
    }
    if (!r.ok) return r.error!;
    if (r.value is! bool) return 'type';
    return r.value == true ? null : '';
  }

  /// The transitions of a checked workflow, or the first engine error (invalid_workflow, then unknown_state).
  static ({String? error, List<Map> transitions}) _prepare(Object? def, Object? state) {
    if (errors(def).isNotEmpty) return (error: 'invalid_workflow', transitions: const []);
    final wf = def as Map;
    if (state is! String || !(wf['states'] as List).contains(state)) {
      return (error: 'unknown_state', transitions: const []);
    }
    return (error: null, transitions: (wf['transitions'] as List).cast<Map>());
  }

  /// Transitions leaving [state], in declaration order, each with its guard outcome (ENGINES.md §7.5). A final
  /// state has none. Blocked transitions are listed too (`allowed: false`) for the screens.
  static AvailableResult available(Object? def, Object? state, Map<String, Object?> ctx,
      [GuardExceptionLogger log = logGuardException]) {
    final p = _prepare(def, state);
    if (p.error != null) return AvailableResult.err(p.error!);
    final out = <TransitionOption>[];
    for (final t in p.transitions) {
      if (!(t['from'] as List).contains(state)) continue;
      final code = t['code'] as String;
      final to = t['to'] as String;
      final g = _runGuard(t, ctx, log);
      if (g == null) {
        out.add(TransitionOption(code: code, to: to, allowed: true));
      } else if (g.isEmpty) {
        out.add(TransitionOption(code: code, to: to, allowed: false, reason: 'guard_failed'));
      } else {
        out.add(TransitionOption(code: code, to: to, allowed: false, reason: 'guard_error', exprError: g));
      }
    }
    return AvailableResult.ok(out);
  }

  /// Validates the transition of code [transition] requested from [state] (ENGINES.md §7.5): the target state and
  /// a copy of the declarative actions, or the first error in the order invalid_workflow, unknown_state,
  /// unknown_transition, not_from_state, guard_failed / guard_error.
  static ValidateResult validate(Object? def, Object? state, Object? transition, Map<String, Object?> ctx,
      [GuardExceptionLogger log = logGuardException]) {
    final p = _prepare(def, state);
    if (p.error != null) return ValidateResult.err(p.error!);
    Map? t;
    for (final x in p.transitions) {
      if (x['code'] == transition) {
        t = x;
        break;
      }
    }
    if (t == null) return const ValidateResult.err('unknown_transition');
    if (!(t['from'] as List).contains(state)) return const ValidateResult.err('not_from_state');
    final g = _runGuard(t, ctx, log);
    if (g != null) return g.isEmpty ? const ValidateResult.err('guard_failed') : ValidateResult.err('guard_error', g);
    final actions = t['actions'] == null
        ? <Map<String, dynamic>>[]
        : [for (final a in jsonDecode(jsonEncode(t['actions'])) as List) Map<String, dynamic>.from(a as Map)];
    return ValidateResult.ok(t['to'] as String, actions);
  }
}
