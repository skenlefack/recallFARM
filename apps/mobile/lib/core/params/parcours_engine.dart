// Pure Dart — no Flutter imports. Contract: packages/params/ENGINES.md §9 (D-17 P-1 to P-12, ADR-023).
// Twin of apps/api/src/params/engine/parcours.ts: both pass packages/params/vectors/parcours.json (RG-PAR-02); the
// architect's oracle tests/contract/parcours/lib/parcours-oracle.mjs is the reference of behaviour (it prevails over
// the prose in case of doubt) and test/engines/parcours_test.dart compares this engine to it on a generated corpus.
//
// No species, no country, no I/O, no clock ("today" is an input), deterministic: same inputs, same outputs, no random
// identifier. Inputs and outputs are JSON-shaped values (maps, lists, strings, numbers) exactly as stored and synced;
// a missing key and a `null` value are told apart where the contract does (JS `undefined` / `null`).
// Business dates `YYYY-MM-DD` in the country time zone, whole UTC days, never DateTime.parse (expr/dates.dart).
library;

import 'dart:collection';

import 'package:uuid/uuid.dart';

import 'expr/dates.dart' show civilFromDays, daysFromCivil;

/// Namespace of the `parcours_task_logs` line ids (contract `x-task-log`, B4).
const String kTaskLogNamespace = '6f1d3c2a-8b4e-5a7f-9c0d-1e2f3a4b5c6d';

/// UUID v5 (RFC 4122, SHA-1 of the namespace bytes then the UTF-8 name) of [name] in [namespace] (package `uuid`).
String uuidV5(String namespace, String name) => const Uuid().v5(namespace, name);

/// Deterministic id of a `parcours_task_logs` line (contract `x-task-log`, B4): UUID v5 of
/// `<enrollment id in lower case>/<log date>` in [kTaskLogNamespace].
String taskLogId(String enrollmentId, String logDate) => uuidV5(kTaskLogNamespace, '${enrollmentId.toLowerCase()}/$logDate');

/// Limits of ENGINES.md §9.15.
const int kParcoursMaxOccurrences = 10000;
const int _maxSafe = 9007199254740991;

/// Closed list of task statuses (D-17 P-10), in report order.
const List<String> kParcoursTaskStatuses = [
  'a_venir', 'en_cours', 'reportee', 'realisee_dans_les_delais', 'realisee_hors_delais', 'non_realisee', 'annulee', //
  'sans_objet',
];

/// Closed list of reasons for a postponement or a cancellation (SEC-PARC-38).
const List<String> kParcoursReasons = [
  'lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire', //
  'meteo', 'deja_fait_ailleurs', 'erreur_de_saisie', 'autre',
];

/// A structural error of a parcours: [path] in the document and [code] (ENGINES.md §9.2).
class ParcoursIssue {
  const ParcoursIssue(this.path, this.code);
  final String path;
  final String code;

  Map<String, dynamic> toJson() => {'path': path, 'code': code};
}

// ---- JSON value helpers (JavaScript semantics where the contract relies on them) --------------------------------------

/// Marker of a missing key (JS `undefined`), distinct from an explicit `null`.
class _Undefined {
  const _Undefined();
}

const Object _u = _Undefined();

final RegExp _snake = RegExp(r'^[a-z0-9_]{1,50}$');
final RegExp _perso = RegExp(r'^f_[a-z0-9_]{1,48}$');
final RegExp _instantRe = RegExp(r'^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$');
final RegExp _currencyRe = RegExp(r'^[A-Z]{3}$');
final RegExp _rangeRe = RegExp(r'^([\^~=]?)(\d+)\.(\d+)\.(\d+)$');
final RegExp _versionRe = RegExp(r'^(\d+)\.(\d+)\.(\d+)$');

bool _isNum(Object? v) => v is num && v.isFinite;
bool _isInt(Object? v) => v is int || (v is double && v.isFinite && v == v.truncateToDouble());
bool _isSnake(Object? v) => v is String && _snake.hasMatch(v);

/// Value of [k] in [o], or [_u] when [o] is not an object or has no such key.
Object? _g(Object? o, String k) => o is Map && o.containsKey(k) ? o[k] : _u;

/// Value of [k] in [o], `null` when missing (JS `o?.k ?? null` reading).
Object? _v(Object? o, String k) {
  final x = _g(o, k);
  return identical(x, _u) ? null : x;
}

bool _own(Object? o, String k) => o is Map && o.containsKey(k);

int _int(Object? v) => (v as num).toInt();

/// JS truthiness.
bool _truthy(Object? v) {
  if (v == null || identical(v, _u) || v == false) return false;
  if (v is num) return v != 0 && !v.isNaN;
  if (v is String) return v.isNotEmpty;
  return true;
}

/// JS strict equality on JSON values (objects by identity).
bool _same(Object? a, Object? b) {
  if (identical(a, _u) || identical(b, _u)) return identical(a, b);
  if (a == null || b == null) return a == null && b == null;
  if (a is num && b is num) return a == b;
  if (a is String && b is String) return a == b;
  if (a is bool && b is bool) return a == b;
  return identical(a, b);
}

bool _listHas(Object? list, Object? v) => list is List && list.any((x) => _same(x, v));

/// JS ToNumber of a JSON value (NaN for objects and missing values).
double _num(Object? v) {
  if (v is num) return v.toDouble();
  if (v == null) return 0;
  if (v is bool) return v ? 1 : 0;
  if (v is String) {
    final s = v.trim();
    return s.isEmpty ? 0 : (double.tryParse(s) ?? double.nan);
  }
  if (v is List) return v.isEmpty ? 0 : (v.length == 1 ? _num(_str(v.first)) : double.nan);
  return double.nan;
}

bool _lt(Object? a, Object? b) => _num(a) < _num(b);
bool _gt(Object? a, Object? b) => _num(a) > _num(b);

/// JS number formatting (integers without a decimal part).
String _numStr(num n) => n is double && n.isFinite && n == n.truncateToDouble() && n.abs() < 1e21 ? n.toInt().toString() : n.toString();

/// JS String() of a JSON value.
String _str(Object? v) {
  if (identical(v, _u)) return 'undefined';
  if (v == null) return 'null';
  if (v is String) return v;
  if (v is num) return _numStr(v);
  if (v is bool) return v.toString();
  if (v is List) return v.map((x) => x == null ? '' : _str(x)).join(',');
  return '[object Object]';
}

String _jsonStr(String s) {
  final b = StringBuffer('"');
  for (final c in s.codeUnits) {
    if (c == 0x22) {
      b.write(r'\"');
    } else if (c == 0x5c) {
      b.write(r'\\');
    } else if (c == 0x0a) {
      b.write(r'\n');
    } else if (c == 0x0d) {
      b.write(r'\r');
    } else if (c == 0x09) {
      b.write(r'\t');
    } else if (c == 0x08) {
      b.write(r'\b');
    } else if (c == 0x0c) {
      b.write(r'\f');
    } else if (c < 0x20) {
      b.write('\\u${c.toRadixString(16).padLeft(4, '0')}');
    } else {
      b.writeCharCode(c);
    }
  }
  b.write('"');
  return b.toString();
}

/// Canonical form (sorted keys) used to compare values of a `bornee` policy.
String _canon(Object? v) {
  if (v is List) return '[${v.map(_canon).join(',')}]';
  if (v is Map) {
    final keys = v.keys.map((k) => k as String).toList()..sort();
    return '{${keys.map((k) => '${_jsonStr(k)}:${_canon(v[k])}').join(',')}}';
  }
  if (identical(v, _u)) return 'undefined';
  if (v is String) return _jsonStr(v);
  if (v is num) return v.isFinite ? _numStr(v) : 'null';
  return _str(v);
}

/// Deep copy of a JSON value into mutable maps and lists.
Object? _clone(Object? v) {
  if (v is Map) return <String, dynamic>{for (final e in v.entries) e.key as String: _clone(e.value)};
  if (v is List) return <dynamic>[for (final x in v) _clone(x)];
  return v;
}

/// `dec(v, n)`: a finite number with at most [n] decimals.
bool _dec(Object? v, int n) {
  if (!_isNum(v)) return false;
  final x = (v as num) * _pow10(n);
  return (x - _jsRound(x)).abs() < 1e-6;
}

num _pow10(int n) => n == 3 ? 1000 : n == 2 ? 100 : n == 1 ? 10 : 1;

/// JS Math.round (half towards +infinity).
int _jsRound(num x) {
  final f = x.floorToDouble();
  return (x - f >= 0.5 ? f + 1 : f).toInt();
}

/// Half-up rounding of n / d (d > 0), floor computed as in the contract (IEEE division then floor).
int _roundDiv(int n, int d) {
  final q = (n / d).floor();
  final r = n - q * d;
  return 2 * r >= d ? q + 1 : q;
}

int _roundDivSigned(int n, int d) => n < 0 ? -_roundDiv(-n, d) : _roundDiv(n, d);

int? _mul(int a, int b) => a != 0 && b > (_maxSafe / a).floor() ? null : a * b;

// ---- Business dates ---------------------------------------------------------------------------------------------------

/// Day number (days from 1970-01-01) of a strict `YYYY-MM-DD`, or null. Read by hand (no regular expression: this is
/// the hot path of generation, reminders and reports), same grammar as `^(\d{4})-(\d{2})-(\d{2})$`.
int? parcoursDay(Object? s) {
  if (s is! String || s.length != 10) return null;
  int digit(int i) {
    final c = s.codeUnitAt(i) - 0x30;
    return c >= 0 && c <= 9 ? c : -1;
  }

  if (s.codeUnitAt(4) != 0x2d || s.codeUnitAt(7) != 0x2d) return null;
  var y = 0;
  for (var i = 0; i < 4; i++) {
    final c = digit(i);
    if (c < 0) return null;
    y = y * 10 + c;
  }
  final m1 = digit(5), m2 = digit(6), d1 = digit(8), d2 = digit(9);
  if (m1 < 0 || m2 < 0 || d1 < 0 || d2 < 0) return null;
  final mo = m1 * 10 + m2;
  final d = d1 * 10 + d2;
  if (mo < 1 || mo > 12 || d < 1) return null;
  final leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
  const dim = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (d > (mo == 2 && leap ? 29 : dim[mo - 1])) return null;
  return daysFromCivil(y, mo, d);
}

/// `YYYY-MM-DD` of a day number.
String parcoursDate(int n) => civilFromDays(n);

/// Normalised UTC instant `YYYY-MM-DDTHH:MM:SS.fffZ` (comparable as text), or null.
String? _instantKey(Object? s) {
  if (s is! String) return null;
  final m = _instantRe.firstMatch(s);
  if (m == null || parcoursDay(m[1]) == null) return null;
  if (int.parse(m[2]!) > 23 || int.parse(m[3]!) > 59 || int.parse(m[4]!) > 59) return null;
  return '${m[1]}T${m[2]}:${m[3]}:${m[4]}.${(m[5] ?? '').padRight(3, '0')}Z';
}

Map<String, dynamic> _fail(String error) => {'ok': false, 'error': error};

// ---- §9.2 Structure -------------------------------------------------------------------------------------------------------

class _Phase {
  _Phase(this.from, this.to);
  final int from;
  final int to;
}

class _Info {
  final Map<String, _Phase> phases = {};
  final Set<String> phaseCodes = {};
  final Map<String, Map> params = {};
  final Set<String> kpis = {};
  final Set<String> codes = {};
}

class _Analysis {
  _Analysis(this.errors, this.info);
  final List<ParcoursIssue> errors;
  final _Info info;
}

/// A window of the contract (both bounds integers in 0..365).
bool _okWindow(Object? w) => _windowOk(w);

bool _windowOk(Object? w) {
  if (w is! Map) return false;
  final b = w['before_days'];
  final a = w['after_days'];
  return _isInt(b) && _isInt(a) && (b as num) >= 0 && (b) <= 365 && (a as num) >= 0 && a <= 365;
}

_Analysis _analyse(Object? doc) {
  final errors = <ParcoursIssue>[];
  final info = _Info();
  void e(String path, String code) => errors.add(ParcoursIssue(path, code));
  if (doc is! Map) return _Analysis([const ParcoursIssue('', 'not_object')], info);

  final dd = doc['duration_days'];
  final int? duration = _isInt(dd) && (dd as num) >= 1 && dd <= 3650 ? _int(dd) : null;
  if (duration == null) e('duration_days', 'duration_invalid');
  final leadRaw = doc['lead_days'];
  final Object lead = leadRaw ?? 0;
  final int first = _isInt(lead) && (lead as num) >= 0 && lead <= 90 ? -_int(lead) : 0;
  if (first == 0 && !(lead is num && lead == 0)) e('lead_days', 'lead_days_invalid');
  final int last = duration == null ? 3649 : duration - 1;

  List? list(String name, int max) {
    final v = doc[name];
    if (v == null) return const [];
    if (v is! List || v.length > max) {
      e(name, '${name}_invalid');
      return null;
    }
    return v;
  }

  // phases
  final phases = doc['phases'];
  if (phases is! List || phases.isEmpty || phases.length > 60) {
    e('phases', 'phases_invalid');
  } else {
    var prevTo = first - 1;
    var prevOk = true;
    for (var i = 0; i < phases.length; i++) {
      final p = phases[i];
      final at = 'phases[$i]';
      if (p is! Map) {
        e(at, 'phase_invalid');
        prevOk = false;
        continue;
      }
      final code = p['code'];
      var codeOk = _isSnake(code);
      if (!codeOk) {
        e('$at.code', 'phase_code_invalid');
      } else if (info.phaseCodes.contains(code)) {
        e('$at.code', 'phase_duplicate');
        codeOk = false;
      } else {
        info.phaseCodes.add(code as String);
      }
      final f = p['from_day'];
      final t = p['to_day'];
      final bounds = _isInt(f) && _isInt(t) && (f as num) >= first && f <= (t as num) && t <= 3649;
      if (!bounds) {
        e(at, 'phase_bounds');
        prevOk = false;
        continue;
      }
      if (prevOk && _int(f) != prevTo + 1) e('$at.from_day', 'phase_gap');
      if (codeOk) info.phases[code as String] = _Phase(_int(f), _int(t));
      prevTo = _int(t);
      prevOk = true;
    }
    final lp = phases.last;
    if (duration != null && lp is Map && _isInt(lp['to_day']) && _int(lp['to_day']) != duration - 1) e('phases', 'phase_end');
  }

  // params (pre-pass: their validity is needed by tasks and budget, reported in their order below)
  final paramErrors = <ParcoursIssue>[];
  final rawParams = doc['params'];
  final List? params = rawParams == null ? const [] : (rawParams is List && rawParams.length <= 50 ? rawParams : null);
  if (params != null) {
    final seen = <String>{};
    for (var i = 0; i < params.length; i++) {
      final p = params[i];
      final at = 'params[$i]';
      void pe(String path, String code) => paramErrors.add(ParcoursIssue(path, code));
      if (p is! Map) {
        pe(at, 'param_invalid');
        continue;
      }
      final code = p['code'];
      if (!_isSnake(code)) {
        pe('$at.code', 'param_code_invalid');
        continue;
      }
      if (seen.contains(code)) {
        pe('$at.code', 'param_duplicate');
        continue;
      }
      seen.add(code as String);
      final n0 = paramErrors.length;
      final type = p['type'];
      final def = _g(p, 'default');
      final mn = _g(p, 'min');
      final mx = _g(p, 'max');
      if (type != 'integer' && type != 'decimal' && type != 'money' && type != 'choice') {
        pe('$at.type', 'param_type_invalid');
      } else if (type == 'integer') {
        if (!(_isInt(def) && _isInt(mn) && _isInt(mx) && (mn as num) <= (def as num) && def <= (mx as num))) pe(at, 'param_bounds');
      } else if (type == 'decimal') {
        if (!(_dec(def, 3) && _dec(mn, 3) && _dec(mx, 3) && (mn as num) <= (def as num) && def <= (mx as num))) pe(at, 'param_bounds');
      } else if (type == 'choice') {
        final vs = p['values'];
        final ok = vs is List &&
            vs.isNotEmpty &&
            vs.every(_isSnake) &&
            vs.toSet().length == vs.length &&
            _listHas(vs, def);
        if (!ok) pe(at, 'param_values');
      } else {
        final bc = p['by_currency'];
        final ok = bc is Map &&
            bc.isNotEmpty &&
            bc.entries.every((en) {
              final m = en.value;
              if (!_currencyRe.hasMatch(en.key as String) || m is! Map) return false;
              final d = _g(m, 'default');
              if (!(_isInt(d) && (d as num) >= 0)) return false;
              final a = _g(m, 'min');
              final b = _g(m, 'max');
              return (identical(a, _u) || (_isInt(a) && (a as num) >= 0 && a <= d)) &&
                  (identical(b, _u) || (_isInt(b) && (b as num) >= d));
            });
        if (!ok) pe(at, 'param_money');
      }
      final adj = p['adjustable'];
      if (adj is! bool) {
        pe('$at.adjustable', 'param_adjustable_invalid');
      } else if (adj && p['sanitary'] == true) {
        pe('$at.adjustable', 'param_sanitary_adjustable');
      }
      if (paramErrors.length == n0) info.params[code] = p;
    }
  }

  // tasks
  final tasks = list('tasks', 1000);
  if (tasks != null) {
    for (var i = 0; i < tasks.length; i++) {
      final t = tasks[i];
      final at = 'tasks[$i]';
      if (t is! Map) {
        e(at, 'task_invalid');
        continue;
      }
      final code = t['code'];
      if (!_isSnake(code)) {
        e('$at.code', 'task_code_invalid');
        continue;
      }
      if ((code as String).startsWith('f_')) {
        e('$at.code', 'task_code_reserved');
        continue;
      }
      if (info.codes.contains(code)) {
        e('$at.code', 'task_duplicate');
        continue;
      }
      info.codes.add(code);
      _Phase? phase;
      if (t['phase'] != null) {
        final ph = t['phase'];
        if (ph is! String || !info.phaseCodes.contains(ph)) {
          e('$at.phase', 'task_phase_unknown');
        } else {
          phase = info.phases[ph];
        }
      }
      bool has(String k) => t[k] != null;
      final kinds = ['day', 'day_param', 'every_days'].where(has).length;
      if (kinds != 1 || (!has('every_days') && (has('from_day') || has('to_day'))) || (has('day_param_offset') && !has('day_param'))) {
        e(at, 'task_schedule');
      } else if (has('day')) {
        final d = t['day'];
        if (!_isInt(d) || (d as num) < first || d > last) {
          e('$at.day', 'task_day_invalid');
        } else if (phase != null && (d < phase.from || d > phase.to)) {
          e('$at.day', 'task_day_outside_phase');
        }
      } else if (has('day_param')) {
        // Day = value of the parameter + day_param_offset (integer, default 0); every admitted value of the parameter must
        // give a day of the parcours (and of the phase).
        final dp = t['day_param'];
        final p = dp is String ? info.params[dp] : null;
        final Object off = has('day_param_offset') ? t['day_param_offset'] as Object : 0;
        if (p == null ||
            p['type'] != 'integer' ||
            !_isInt(off) ||
            (p['min'] as num) + (off as num) < first ||
            (p['max'] as num) + off > last) {
          e('$at.day_param', 'task_day_param_invalid');
        } else if (phase != null && ((p['min'] as num) + off < phase.from || (p['max'] as num) + off > phase.to)) {
          e('$at.day_param', 'task_day_outside_phase');
        }
      } else {
        final ev = t['every_days'];
        if (!_isInt(ev) || (ev as num) < 1 || ev > 365) e('$at.every_days', 'task_every_invalid');
        final Object? from = has('from_day') ? t['from_day'] : (phase != null ? phase.from : first);
        final Object? to = has('to_day') ? t['to_day'] : (phase != null ? phase.to : last);
        if (!_isInt(from) ||
            !_isInt(to) ||
            (from as num) < first ||
            from > (to as num) ||
            to > last ||
            (phase != null && (from < phase.from || to > phase.to))) {
          e(at, 'task_range_invalid');
        }
      }
      if (has('window') && !_windowOk(t['window'])) e('$at.window', 'task_window_invalid');
      if (has('late_limit_days')) {
        final l = t['late_limit_days'];
        if (!(_isInt(l) && (l as num) >= 0 && l <= 365)) e('$at.late_limit_days', 'task_late_limit_invalid');
      }
      if (has('window_adjust')) {
        final wa = t['window_adjust'];
        if (t['critical'] == true || t['sanitary'] == true) {
          e('$at.window_adjust', 'task_window_adjust_forbidden');
        } else {
          final w = t['window'];
          final Object wb = _v(w, 'before_days') ?? 0;
          final Object wf = _v(w, 'after_days') ?? 0;
          final ok = wa is Map &&
              _isInt(wa['before_max']) &&
              _isInt(wa['after_max']) &&
              (wa['before_max'] as num) >= 0 &&
              (wa['after_max'] as num) >= 0 &&
              (wa['before_max'] as num) <= 365 &&
              (wa['after_max'] as num) <= 365 &&
              _num(wb) <= _num(wa['before_max']) &&
              _num(wf) <= _num(wa['after_max']);
          if (!ok) e('$at.window_adjust', 'task_window_adjust_invalid');
        }
      }
    }
  }

  // health_steps
  final steps = list('health_steps', 200);
  if (steps != null) {
    for (var i = 0; i < steps.length; i++) {
      final s = steps[i];
      final at = 'health_steps[$i]';
      if (s is! Map) {
        e(at, 'step_invalid');
        continue;
      }
      final code = s['code'];
      if (!_isSnake(code)) {
        e('$at.code', 'step_code_invalid');
        continue;
      }
      if (info.codes.contains(code)) {
        e('$at.code', 'step_duplicate');
        continue;
      }
      info.codes.add(code as String);
      if (!_isSnake(s['disease'])) e('$at.disease', 'step_disease_invalid');
      final o = s['offset_days'];
      if (s['day_param'] != null) {
        final dp = s['day_param'];
        final sp = dp is String ? info.params[dp] : null;
        final Object soff = s['day_param_offset'] ?? 0;
        if (o != null ||
            sp == null ||
            sp['type'] != 'integer' ||
            !_isInt(soff) ||
            (sp['min'] as num) + (soff as num) < first ||
            (sp['max'] as num) + soff > last) {
          e('$at.day_param', 'step_day_param_invalid');
        }
      } else if (s['day_param_offset'] != null || !_isInt(o) || (o as num) < first || o > last) {
        e('$at.offset_days', 'step_offset_invalid');
      }
      if (s['window'] != null && !_windowOk(s['window'])) e('$at.window', 'step_window_invalid');
    }
  }

  if (params == null) {
    e('params', 'params_invalid');
  } else {
    errors.addAll(paramErrors);
  }

  // kpis
  final kpis = list('kpis', 50);
  if (kpis != null) {
    final seen = <String>{};
    for (var i = 0; i < kpis.length; i++) {
      final k = kpis[i];
      final at = 'kpis[$i]';
      if (k is! Map) {
        e(at, 'kpi_invalid');
        continue;
      }
      final code = k['code'];
      if (!_isSnake(code)) {
        e('$at.code', 'kpi_code_invalid');
        continue;
      }
      if (seen.contains(code)) {
        e('$at.code', 'kpi_duplicate');
        continue;
      }
      seen.add(code as String);
      final n0 = errors.length;
      if (!_isSnake(k['kpi'])) e('$at.kpi', 'kpi_ref_invalid');
      if (k['direction'] != 'max' && k['direction'] != 'min') e('$at.direction', 'kpi_direction_invalid');
      final hasT = k['target'] != null;
      final hasC = k['curve'] != null;
      if (!hasT && !hasC) e(at, 'kpi_target_invalid');
      if (hasT && !_isNum(k['target'])) e('$at.target', 'kpi_target_invalid');
      if (hasC) {
        final c = k['curve'];
        var ok = c is List && c.length >= 2 && c.length <= 400;
        if (ok) {
          for (var j = 0; j < c.length && ok; j++) {
            final p = c[j];
            ok = p is Map &&
                _isInt(p['day']) &&
                (p['day'] as num) >= first &&
                (p['day'] as num) <= last &&
                _isNum(p['value']) &&
                (j == 0 || (p['day'] as num) > ((c[j - 1] as Map)['day'] as num));
          }
        }
        if (!ok) e('$at.curve', 'kpi_curve_invalid');
      }
      final tol = k['tolerance_pct'];
      if (tol != null && !(_isNum(tol) && (tol as num) >= 0 && tol <= 100)) e('$at.tolerance_pct', 'kpi_tolerance_invalid');
      if (errors.length == n0) info.kpis.add(code);
    }
  }

  // alerts
  final alerts = list('alerts', 50);
  if (alerts != null) {
    final seen = <String>{};
    for (var i = 0; i < alerts.length; i++) {
      final a = alerts[i];
      final at = 'alerts[$i]';
      if (a is! Map) {
        e(at, 'alert_invalid');
        continue;
      }
      final code = a['code'];
      if (!_isSnake(code)) {
        e('$at.code', 'alert_code_invalid');
        continue;
      }
      if (seen.contains(code)) {
        e('$at.code', 'alert_duplicate');
        continue;
      }
      seen.add(code as String);
      final kpi = a['kpi'];
      if (!(kpi is String && info.kpis.contains(kpi))) e('$at.kpi', 'alert_kpi_unknown');
      if (!const ['>', '>=', '<', '<='].contains(a['op'])) e('$at.op', 'alert_op_invalid');
      final hc = a['threshold_curve'] != null;
      final th = a['threshold'];
      if (hc == _isNum(th) || (th != null && !_isNum(th))) {
        e('$at.threshold', 'alert_threshold_invalid');
      } else if (hc) {
        final c = a['threshold_curve'];
        var ok = c is List && c.length >= 2;
        if (ok) {
          for (var j = 0; j < c.length && ok; j++) {
            final p = c[j];
            ok = p is Map &&
                _isInt(p['day']) &&
                _isNum(p['value']) &&
                (j == 0 || (p['day'] as num) > ((c[j - 1] as Map)['day'] as num));
          }
        }
        if (!ok) e('$at.threshold_curve', 'alert_threshold_invalid');
      }
      if (!const ['info', 'attention', 'critique'].contains(a['severity'])) e('$at.severity', 'alert_severity_invalid');
      final ph = a['phases'];
      if (ph != null && !(ph is List && ph.isNotEmpty && ph.every((p) => p is String && info.phaseCodes.contains(p)))) {
        e('$at.phases', 'alert_phase_unknown');
      }
    }
  }

  // budget
  final blp = doc['budget_loss_param'];
  final bool? lossOk = blp == null ? null : (blp is String && info.params[blp]?['type'] == 'decimal');
  if (lossOk == false) e('budget_loss_param', 'budget_loss_param_invalid');
  final lines = list('budget_lines', 100);
  if (lines != null) {
    final seen = <String>{};
    for (var i = 0; i < lines.length; i++) {
      final l = lines[i];
      final at = 'budget_lines[$i]';
      if (l is! Map) {
        e(at, 'line_invalid');
        continue;
      }
      final code = l['code'];
      if (!_isSnake(code)) {
        e('$at.code', 'line_code_invalid');
        continue;
      }
      if (seen.contains(code)) {
        e('$at.code', 'line_duplicate');
        continue;
      }
      seen.add(code as String);
      if (l['kind'] != 'cout' && l['kind'] != 'recette') e('$at.kind', 'line_kind_invalid');
      final basis = l['basis'];
      if (!const ['sujet_initial', 'sujet_final', 'lot'].contains(basis)) {
        e('$at.basis', 'line_basis_invalid');
      } else if (basis == 'sujet_final' && lossOk != true) {
        e('$at.basis', 'line_loss_missing');
      }
      final hq = l['quantity'] != null;
      final hp = l['quantity_param'] != null;
      final qpk = l['quantity_param'];
      final qp = hp && qpk is String ? info.params[qpk] : null;
      final q = l['quantity'];
      if (hq == hp ||
          (hq && !(_dec(q, 3) && (q as num) >= 0 && q <= 1e6)) ||
          (hp && !(qp != null && (qp['type'] == 'integer' || qp['type'] == 'decimal') && (qp['min'] as num) >= 0))) {
        e('$at.quantity', 'line_quantity_invalid');
      }
      final pp = l['price_param'];
      if (!(pp is String && info.params[pp]?['type'] == 'money')) e('$at.price_param', 'line_price_invalid');
    }
  }

  final ms = list('milestones', 20);
  final msCodes = <String>{};
  if (ms != null) {
    for (var i = 0; i < ms.length; i++) {
      final m = ms[i];
      final at = 'milestones[$i]';
      if (m is! Map || !_isSnake(m['code']) || msCodes.contains(m['code'])) {
        e(at, 'milestone_invalid');
        continue;
      }
      msCodes.add(m['code'] as String);
      final d = m['day'];
      final prev = i > 0 ? ms[i - 1] : null;
      if (!_isInt(d) ||
          (d as num) < first ||
          d > last ||
          (prev is Map && _isInt(prev['day']) && d <= (prev['day'] as num))) {
        e('$at.day', 'milestone_day_invalid');
      }
      final s = m['max_shift_days'];
      if (!_isInt(s) || (s as num) < 0 || s > 365) e('$at.max_shift_days', 'milestone_shift_invalid');
    }
  }
  final an = doc['anchor'];
  if (an != null &&
      !(an is Map &&
          (an['type'] == 'debut' ||
              (an['type'] == 'cible' &&
                  _isInt(an['target_day']) &&
                  (an['target_day'] as num) >= first &&
                  (an['target_day'] as num) <= last)))) {
    e('anchor', 'anchor_invalid');
  }
  final sda = doc['start_date_adjust'];
  if (sda != null &&
      !(sda is Map &&
          _isInt(sda['max_days_before']) &&
          _isInt(sda['max_days_after']) &&
          (sda['max_days_before'] as num) >= 0 &&
          (sda['max_days_before'] as num) <= 30 &&
          (sda['max_days_after'] as num) >= 0 &&
          (sda['max_days_after'] as num) <= 90)) {
    e('start_date_adjust', 'start_adjust_invalid');
  }
  return _Analysis(errors, info);
}

bool _valid(Object? doc) => _analyse(doc).errors.isEmpty;

// ---- §9.3 Resolution -----------------------------------------------------------------------------------------------------

const Set<String> _reserved = {'kind', 'code', 'version', 'level', 'base', 'override', 'param_locks', 'i18n', 'derived_from'};

String? _checkValue(Object? pol, Object? nv, Object? ov, bool hasOld) {
  if (pol == null || identical(pol, _u)) return null;
  if (pol is! Map) return 'verrouillee';
  final p = pol['policy'];
  if (p == 'libre') return null;
  if (p == 'verrouillee') return 'verrouillee';
  if (p == 'ajout_seulement') return 'ajout_seulement';
  if (p != 'bornee') return 'verrouillee';
  final values = pol['values'];
  if (values is List) {
    final c = _canon(nv);
    return values.any((x) => _canon(x) == c) ? null : 'bornee';
  }
  if (!_isNum(nv)) return 'bornee';
  final minD = _g(pol, 'min_delta');
  final maxD = _g(pol, 'max_delta');
  if (!identical(minD, _u) || !identical(maxD, _u)) {
    if (!hasOld || !_isNum(ov)) return 'bornee';
    final d = (nv as num) - (ov as num);
    return (identical(minD, _u) || d >= _num(minD)) && (identical(maxD, _u) || d <= _num(maxD)) ? null : 'bornee';
  }
  final mn = _g(pol, 'min');
  final mx = _g(pol, 'max');
  return (identical(mn, _u) || (nv as num) >= _num(mn)) && (identical(mx, _u) || (nv as num) <= _num(mx)) ? null : 'bornee';
}

/// npm semantics on strict MAJOR.MINOR.PATCH (`^`, `~`, `=` or bare).
bool parcoursRangeSatisfied(Object? version, Object? range) {
  final m = _rangeRe.firstMatch(range == null ? '' : _str(range));
  final n = _versionRe.firstMatch(version == null ? '' : _str(version));
  if (m == null || n == null) return false;
  final a = double.parse(m[2]!), b = double.parse(m[3]!), c = double.parse(m[4]!);
  final x = double.parse(n[1]!), y = double.parse(n[2]!), z = double.parse(n[3]!);
  final ge = x != a ? x > a : (y != b ? y > b : z >= c);
  switch (m[1]) {
    case '^':
      return a > 0 ? x == a && ge : (b > 0 ? x == 0 && y == b && ge : x == 0 && y == 0 && z == c);
    case '~':
      return x == a && y == b && ge;
    default:
      return x == a && y == b && z == c;
  }
}

bool _windowGuarded(Object? t) => _v(t, 'critical') == true || _v(t, 'sanitary') == true;

/// Entries of a JS object spread (`{...v}`).
Map<String, dynamic> _spread(Object? v) {
  if (v is Map) return {for (final e in v.entries) e.key as String: e.value};
  if (v is List) return {for (var i = 0; i < v.length; i++) '$i': v[i]};
  if (v is String) return {for (var i = 0; i < v.length; i++) '$i': v[i]};
  return {};
}

Object? _find(Object? list, Object? code) {
  if (list is! List) return null;
  for (final x in list) {
    if (_same(_g(x, 'code'), code)) return x;
  }
  return null;
}

// ---- §9.4 Farm adjustments ---------------------------------------------------------------------------------------------

String? _paramValue(Map p, Object? v, String currency) {
  final type = p['type'];
  if (type == 'integer') {
    if (!_isInt(v)) return 'type';
    return (v as num) >= (p['min'] as num) && v <= (p['max'] as num) ? null : 'hors_bornes';
  }
  if (type == 'decimal') {
    if (!_dec(v, 3)) return 'type';
    return (v as num) >= (p['min'] as num) && v <= (p['max'] as num) ? null : 'hors_bornes';
  }
  if (type == 'choice') {
    if (v is! String) return 'type';
    return _listHas(p['values'], v) ? null : 'hors_bornes';
  }
  if (v is! Map || !_isInt(v['amount_minor']) || v['currency'] is! String) return 'type';
  final m = _v(p['by_currency'], currency);
  if (v['currency'] != currency || m is! Map) return 'devise';
  final amount = v['amount_minor'] as num;
  final mx = _g(m, 'max');
  return amount >= (_v(m, 'min') as num? ?? 0) && (identical(mx, _u) || amount <= _num(mx)) ? null : 'hors_bornes';
}

Object? _defaultValue(Map p, String currency) {
  if (p['type'] == 'money') {
    final m = _v(p['by_currency'], currency);
    return _truthy(m) ? {'amount_minor': _v(m, 'default'), 'currency': currency} : null;
  }
  return _clone(p['default']);
}

// ---- §9.6 Generation ----------------------------------------------------------------------------------------------------

class _Occ {
  _Occ(this.seq, this.key, this.code, this.n, this.kind, this.day, this.due, this.ws, this.we, this.before, this.after,
      this.phase, this.extra, this.startFrozen);
  final bool startFrozen;
  final int seq;
  final String key;
  final Object? code;
  final int n;
  final String kind;
  final int day;
  final int due;
  final int ws;
  final int we;
  final int before;
  final int after;
  final String? phase;
  final _Extra extra;
}

class _Extra {
  _Extra({required this.critical, required this.hasCategory, this.category, required this.reminder, required this.ajuste, this.lateLimit});
  final bool critical;
  final bool hasCategory;
  final Object? category;
  final String reminder;
  final bool ajuste;
  final int? lateLimit;
}

/// A dated event applied to an occurrence (§9.6 rule 3): kind 0 start date, 1 milestone, 2 window.
class _Ev {
  _Ev(this.kind, this.date, this.seq, this.order, {this.window, this.day0, this.mcode, this.mvalue});
  final int kind;
  final int date;
  final int seq;
  final int order;
  final Map? window;
  final int? day0;
  final String? mcode;
  final int? mvalue;
}

class _TooMany implements Exception {
  const _TooMany();
}

class _Enrollment {
  _Enrollment(this.s, this.sd, this.day0);
  final int s;
  final int sd;
  final int day0;
}

Object _enrollment(Object? doc, Object? enr) {
  if (!_valid(doc)) return 'invalid_parcours';
  final s = parcoursDay(_v(enr, 'start_date'));
  if (s == null) return 'invalid_date';
  final Object sd = _v(enr, 'start_day') ?? 0;
  final d = doc as Map;
  final lead = d['lead_days'] == null ? 0 : _int(d['lead_days']);
  if (!_isInt(sd) || (sd as num) < -lead || sd > _int(d['duration_days']) - 1) return 'invalid_start_day';
  return _Enrollment(s, _int(sd), s - _int(sd));
}

Map? _phaseAt(Map doc, int d) {
  for (final p in doc['phases'] as List) {
    if ((p['from_day'] as num) <= d && d <= (p['to_day'] as num)) return p as Map;
  }
  return null;
}

/// Day value of an integer parameter: the adjusted value when it is an integer in [min, max] of the parameter, else its
/// default (ENGINES §9.6 parity decision, SEC-PARC-28: a forged local value is ignored).
int _paramDay(Map doc, Object? code, Map values) {
  final p = (doc['params'] as List).firstWhere((x) => (x as Map)['code'] == code) as Map;
  final v = values[code];
  return _int(_isInt(v) && (v as num) >= (p['min'] as num) && v <= (p['max'] as num) ? v : p['default']);
}

/// `day_param_offset` of a task or a step (integer, default 0).
int _dayOffset(Map x) => _isInt(x['day_param_offset']) ? _int(x['day_param_offset']) : 0;

/// Day of a health step: `offset_days`, or parameter value + `day_param_offset`.
int _stepDay(Map doc, Map s, Map values) => _truthy(s['day_param']) ? _paramDay(doc, s['day_param'], values) + _dayOffset(s) : _int(s['offset_days']);

/// Keys of an occurrence (§9.6 point 7), in output order; the first 13 are always present (`category` when the source
/// declares one).
const List<String> _occKeys = [
  'key', 'code', 'n', 'kind', 'day', 'due_date', 'window_start', 'window_end', 'phase', 'critical', 'category', //
  'reminder', 'ajuste', 'status', 'reason', 'done_date', 'ecart_jours', 'trop_tard', 'reportee', 'rattrapable', 'realisation_retiree', 'start_frozen',
];
const Map<String, int> _occIndex = {
  'key': 0, 'code': 1, 'n': 2, 'kind': 3, 'day': 4, 'due_date': 5, 'window_start': 6, 'window_end': 7, 'phase': 8, //
  'critical': 9, 'category': 10, 'reminder': 11, 'ajuste': 12, 'status': 13, 'reason': 14, 'done_date': 15,
  'ecart_jours': 16, 'trop_tard': 17, 'reportee': 18, 'rattrapable': 19, 'realisation_retiree': 20, 'start_frozen': 21,
};

/// One generated occurrence (§9.6): a JSON object like any other (read, written, encoded, compared as a
/// `Map<String, dynamic>`), stored in fixed slots (the object and one slot list, no hash table) to keep a lot of 7 000
/// occurrences within the ENGINES.md §9.15 budget. Keys outside the contract, if a caller adds some, go to a side map.
final class ParcoursOccurrence extends MapBase<String, dynamic> {
  ParcoursOccurrence._(Object? key, Object? code, int n, String kind, int day, String due, String ws, String we, String? phase,
      bool critical, bool hasCategory, Object? category, String reminder, bool ajuste)
      : _mask = hasCategory ? 0x1fff : 0x1fff & ~(1 << 10) {
    _slots
      ..[0] = key
      ..[1] = code
      ..[2] = n
      ..[3] = kind
      ..[4] = day
      ..[5] = due
      ..[6] = ws
      ..[7] = we
      ..[8] = phase
      ..[9] = critical
      ..[10] = category
      ..[11] = reminder
      ..[12] = ajuste;
  }

  final List<Object?> _slots = List<Object?>.filled(22, null);
  int _mask;
  Map<String, dynamic>? _more;

  @override
  dynamic operator [](Object? key) {
    final i = _occIndex[key];
    if (i == null) return _more?[key];
    return _mask & (1 << i) != 0 ? _slots[i] : null;
  }

  @override
  void operator []=(String key, dynamic value) {
    final i = _occIndex[key];
    if (i == null) {
      (_more ??= <String, dynamic>{})[key] = value;
      return;
    }
    _slots[i] = value;
    _mask |= 1 << i;
  }

  @override
  bool containsKey(Object? key) {
    final i = _occIndex[key];
    return i == null ? (_more?.containsKey(key) ?? false) : _mask & (1 << i) != 0;
  }

  @override
  dynamic remove(Object? key) {
    final i = _occIndex[key];
    if (i == null) return _more?.remove(key);
    if (_mask & (1 << i) == 0) return null;
    final v = _slots[i];
    _slots[i] = null;
    _mask &= ~(1 << i);
    return v;
  }

  @override
  void clear() {
    _mask = 0;
    _slots.fillRange(0, _slots.length, null);
    _more = null;
  }

  @override
  Iterable<String> get keys sync* {
    for (var i = 0; i < _occKeys.length; i++) {
      if (_mask & (1 << i) != 0) yield _occKeys[i];
    }
    final more = _more;
    if (more != null) yield* more.keys;
  }

  @override
  int get length {
    var n = _more?.length ?? 0;
    for (var m = _mask; m != 0; m &= m - 1) {
      n++;
    }
    return n;
  }
}

// ---- Public API ------------------------------------------------------------------------------------------------------------

/// The parcours engine (ENGINES.md §9). Static, pure functions over JSON-shaped values.
abstract final class ParcoursEngine {
  /// §9.2 Structural errors, in checking order; empty = valid.
  static List<ParcoursIssue> parcoursErrors(Object? doc) => _analyse(doc).errors;

  /// §9.3 Global parcours + Structure overlay: generic policies (§1, org level), sanitary tightening (SEC-PARC-36),
  /// Structure locks that only tighten (SEC-PARC-41). `{ doc, stamp, rejected, base_incompatible }`.
  static Map<String, dynamic> resolveParcours(Object? globalDoc, Object? overlay) {
    final g = globalDoc is Map ? globalDoc : const <String, dynamic>{};
    final out = _clone(g) as Map<String, dynamic>;
    final rejected = <Map<String, dynamic>>[];
    String stamp(Map d) => '${_str(_g(d, 'level'))}:${_str(_g(d, 'code'))}@${_str(_g(d, 'version'))}';
    if (overlay == null) return {'doc': out, 'stamp': stamp(g), 'rejected': rejected, 'base_incompatible': false};
    final base = _g(overlay, 'base');
    if (base is! Map || !_same(_g(base, 'code'), _g(g, 'code')) || !parcoursRangeSatisfied(_v(g, 'version'), _v(base, 'version_range'))) {
      return {'doc': out, 'stamp': stamp(g), 'rejected': rejected, 'base_incompatible': true};
    }
    final o = overlay as Map;
    final ovRaw = g['override'];
    final Map ov = ovRaw is Map ? ovRaw : const {};
    Object? pol(String k) => ov.containsKey(k) ? ov[k] : _u;
    void reject(String property, String reason) => rejected.add({'property': property, 'reason': reason});

    for (final prop in o.keys.cast<String>()) {
      if (_reserved.contains(prop)) continue;
      final nv = o[prop];
      final old = _g(out, prop);
      final p = pol(prop);
      if (!identical(p, _u) && p != null && !(p is Map && p['policy'] == 'libre')) {
        final oldList = old == null || identical(old, _u) ? <dynamic>[] : old;
        if (p is Map &&
            p['policy'] == 'ajout_seulement' &&
            nv is List &&
            oldList is List &&
            [...nv, ...oldList].every((x) => x is Map && x['code'] is String)) {
          final list = oldList;
          for (final el in nv.cast<Map>()) {
            final i = list.indexWhere((x) => (x as Map)['code'] == el['code']);
            if (i < 0) {
              list.add(_clone(el));
              continue;
            }
            final target = list[i] as Map;
            for (final f in el.keys.cast<String>()) {
              if (f == 'code') continue;
              final fp = ov.containsKey('$prop.$f') ? ov['$prop.$f'] : pol(f);
              final r = _checkValue(fp, el[f], _g(target, f), target.containsKey(f));
              if (r != null) {
                reject('$prop.${el['code']}.$f', r);
              } else {
                target[f] = _clone(el[f]);
              }
            }
          }
          out[prop] = list;
          continue;
        }
        final r = _checkValue(p, nv, old, out.containsKey(prop));
        if (r != null) {
          reject(prop, r);
        } else {
          out[prop] = _clone(nv);
        }
        continue;
      }
      final pointed = ov.keys.cast<String>().where((k) {
        final x = ov[k];
        return k.startsWith('$prop.') && x != null && !(x is Map && x['policy'] == 'libre');
      });
      if (pointed.isNotEmpty && !(nv is Map && old is Map)) {
        reject(prop, 'verrouillee');
        continue;
      }
      out[prop] = _clone(nv);
    }
    final oi = o['i18n'];
    if (oi is Map) {
      final cur = out['i18n'];
      final i18n = cur is Map ? cur : <String, dynamic>{};
      out['i18n'] = i18n;
      for (final en in oi.entries) {
        i18n[en.key] = <String, dynamic>{..._spread(i18n[en.key]), ..._spread(_clone(en.value))};
      }
    }
    // Tightening only (SEC-PARC-26, 36; review v2 B1), whatever the declared policies, on EFFECTIVE values: a health
    // step is critical unless `critical: false`; a task or a biosecurity item only with `critical: true`. A protected
    // element removed by the overlay is restored.
    void restore(Map o, Object? g, String f) {
      if (_own(g, f)) {
        o[f] = _clone((g as Map)[f]);
      } else {
        o.remove(f);
      }
    }

    bool effCritical(String list, Object? x) => list == 'health_steps' ? _v(x, 'critical') != false : _v(x, 'critical') == true;
    Map? findIn(Object? list, Object? code) {
      if (list is! List) return null;
      for (final x in list) {
        if (x is Map && _same(_g(x, 'code'), code)) return x;
      }
      return null;
    }

    for (final listName in const ['tasks', 'health_steps', 'biosecurity']) {
      final gl = g[listName];
      if (gl is! List) continue;
      final isStep = listName == 'health_steps';
      for (final gi in gl) {
        final gcode = _g(gi, 'code');
        final code = _str(gcode);
        final guarded = isStep || effCritical(listName, gi) || _v(gi, 'sanitary') == true;
        final r = findIn(out[listName], gcode);
        if (r == null) {
          if (!guarded) continue;
          if (out[listName] is! List) out[listName] = <dynamic>[];
          (out[listName] as List).add(_clone(gi));
          reject('$listName.$code', 'desserrement');
          continue;
        }
        if (effCritical(listName, gi) && !effCritical(listName, r)) {
          restore(r, gi, 'critical');
          reject('$listName.$code.critical', 'desserrement');
        }
        if (_v(gi, 'sanitary') == true && r['sanitary'] != true) {
          r['sanitary'] = true;
          reject('$listName.$code.sanitary', 'desserrement');
        }
        if (listName != 'biosecurity' && guarded) {
          final Object gw = _v(gi, 'window') ?? const {'before_days': 0, 'after_days': 0};
          final Object rw = r['window'] is Map ? r['window'] as Map : const {'before_days': 0, 'after_days': 0};
          if (!(_num(_g(rw, 'before_days')) <= _num(_g(gw, 'before_days')) && _num(_g(rw, 'after_days')) <= _num(_g(gw, 'after_days')))) {
            restore(r, gi, 'window');
            reject('$listName.$code.window', 'desserrement');
          }
          final gl2 = _v(gi, 'late_limit_days');
          final rl = r['late_limit_days'];
          if (_isInt(gl2) && !(_isInt(rl) && (rl as num) <= (gl2 as num))) {
            r['late_limit_days'] = gl2;
            reject('$listName.$code.late_limit_days', 'desserrement');
          }
          // Engine review S6: no time loosening of a protected element. The disease never changes; the period never gets
          // longer; day, offset and range move only under an explicit `bornee` policy of the global (already applied by
          // §1), never under `libre` or without a policy.
          if (_own(gi, 'disease') && !_same(_g(r, 'disease'), _g(gi, 'disease'))) {
            restore(r, gi, 'disease');
            reject('$listName.$code.disease', 'desserrement');
          }
          final ge = _v(gi, 'every_days');
          final re = r['every_days'];
          if (_isInt(ge) && !(_isInt(re) && (re as num) <= (ge as num))) {
            restore(r, gi, 'every_days');
            reject('$listName.$code.every_days', 'desserrement');
          }
          for (final f in const ['day', 'day_param', 'day_param_offset', 'offset_days', 'from_day', 'to_day']) {
            if (_canon(_g(r, f)) == _canon(_g(gi, f))) continue;
            final pf = ov.containsKey('$listName.$f') ? ov['$listName.$f'] : pol(f);
            if (pf is Map && pf['policy'] == 'bornee') continue;
            restore(r, gi, f);
            reject('$listName.$code.$f', 'desserrement');
          }
        }
      }
    }
    // Parameters: never sanitary -> not sanitary, fixed -> adjustable, wider bounds, wider choice list; a sanitary or
    // fixed parameter removed is restored (B1).
    final gp = g['params'];
    for (final gi in gp is List ? gp : const []) {
      final gcode = _g(gi, 'code');
      final code = _str(gcode);
      final r = findIn(out['params'], gcode);
      if (r == null) {
        if (_v(gi, 'sanitary') == true || _v(gi, 'adjustable') == false) {
          if (out['params'] is! List) out['params'] = <dynamic>[];
          (out['params'] as List).add(_clone(gi));
          reject('params.$code', 'desserrement');
        }
        continue;
      }
      if (_v(gi, 'sanitary') == true && r['sanitary'] != true) {
        r['sanitary'] = true;
        reject('params.$code.sanitary', 'desserrement');
      }
      if (_v(gi, 'adjustable') == false && r['adjustable'] != false) {
        r['adjustable'] = false;
        reject('params.$code.adjustable', 'desserrement');
      }
      if (!_same(_g(r, 'type'), _g(gi, 'type'))) {
        r.removeWhere((k, _) => k != 'code');
        r.addAll(_clone(gi) as Map<String, dynamic>);
        reject('params.$code.type', 'desserrement');
        continue;
      }
      final gmin = _v(gi, 'min');
      final gmax = _v(gi, 'max');
      if (_isNum(gmin) && !(_isNum(r['min']) && (r['min'] as num) >= (gmin as num))) {
        r['min'] = gmin;
        reject('params.$code.min', 'desserrement');
      }
      if (_isNum(gmax) && !(_isNum(r['max']) && (r['max'] as num) <= (gmax as num))) {
        r['max'] = gmax;
        reject('params.$code.max', 'desserrement');
      }
      final gv = _v(gi, 'values');
      if (gv is List && !(r['values'] is List && (r['values'] as List).every((v) => _listHas(gv, v)))) {
        r['values'] = _clone(gv);
        reject('params.$code.values', 'desserrement');
      }
      if (_isNum(r['default']) && _isNum(r['min']) && (r['default'] as num) < (r['min'] as num)) r['default'] = r['min'];
      if (_isNum(r['default']) && _isNum(r['max']) && (r['default'] as num) > (r['max'] as num)) r['default'] = r['max'];
      if (r['values'] is List && !_listHas(r['values'], _g(r, 'default'))) {
        if (_own(gi, 'default')) {
          r['default'] = _clone((gi as Map)['default']);
        } else {
          r.remove('default');
        }
      }
    }
    // Structure locks for its members (SEC-PARC-41): accepted only if they tighten, each one whole or nothing.
    final locks = o['param_locks'];
    for (final lock in locks is List ? locks : const []) {
      final lockCode = _g(lock, 'code');
      final prop = 'param_locks.${_str(lockCode)}';
      final p = _find(out['params'] ?? const [], lockCode);
      if (p is! Map) {
        reject(prop, 'inconnu');
        continue;
      }
      final next = _clone(p) as Map<String, dynamic>;
      final type = p['type'];
      String? reason;
      if (_own(lock, 'min')) {
        final mn = (lock as Map)['min'];
        if (!_isNum(mn) || type == 'money' || type == 'choice' || _lt(mn, _g(p, 'min')) || _gt(mn, _g(p, 'max'))) {
          reason = 'desserrement';
        } else {
          next['min'] = mn;
        }
      }
      if (reason == null && _own(lock, 'max')) {
        final mx = (lock as Map)['max'];
        if (!_isNum(mx) || type == 'money' || type == 'choice' || _gt(mx, _g(p, 'max')) || _lt(mx, _g(next, 'min'))) {
          reason = 'desserrement';
        } else {
          next['max'] = mx;
        }
      }
      if (reason == null && _own(lock, 'value')) {
        final v = (lock as Map)['value'];
        bool inRange() => _num(v) >= _num(_g(next, 'min')) && _num(v) <= _num(_g(next, 'max'));
        final values = p['values'];
        final ok = type == 'choice'
            ? (values is List ? _listHas(values, v) : (values is String && values.contains(_str(v))))
            : type == 'integer'
                ? _isInt(v) && inRange()
                : type == 'decimal'
                    ? _dec(v, 3) && inRange()
                    : false;
        if (!ok) {
          reason = 'desserrement';
        } else {
          next['default'] = v;
          next['adjustable'] = false;
        }
      }
      if (reason == null && _own(lock, 'adjustable')) {
        if ((lock as Map)['adjustable'] != false) {
          reason = 'desserrement';
        } else {
          next['adjustable'] = false;
        }
      }
      if (reason != null) {
        reject(prop, reason);
        continue;
      }
      if (_isNum(next['default']) && _isNum(next['min']) && (next['default'] as num) < (next['min'] as num)) next['default'] = next['min'];
      if (_isNum(next['default']) && _isNum(next['max']) && (next['default'] as num) > (next['max'] as num)) next['default'] = next['max'];
      next['locked_by_org'] = true;
      p.addAll(next);
    }
    return {
      'doc': out,
      'stamp': '${stamp(g)}+org:${_str(_g(o, 'code'))}@${_str(_g(o, 'version'))}',
      'rejected': rejected,
      'base_incompatible': false,
    };
  }

  /// Business date (day number) of a UTC instant `...Z` for a fixed country offset in minutes (Africa/Douala = 60; the
  /// caller provides the offset at that date: no IANA base in Dart, Q-PAR-SPEC-04). Null when unreadable.
  static int? businessDate(Object? at, [Object? offsetMinutes = 0]) {
    final k = _instantKey(at);
    if (k == null || !_isInt(offsetMinutes)) return null;
    final d = parcoursDay(k.substring(0, 10))!;
    final minutes = int.parse(k.substring(11, 13)) * 60 + int.parse(k.substring(14, 16)) + _int(offsetMinutes);
    return d + (minutes / 1440).floor();
  }

  /// First realisation of a lot (P-12, review v2 point 7): smallest normalised `at` of the `fait` entries whose id, `at`
  /// and `done_date` are readable (every log line of the lot, orphans included); null otherwise. Computable offline.
  static String? firstRealisationAt(Object? entries) {
    String? best;
    for (final e in entries is List ? entries : const []) {
      if (e is! Map || e['state'] != 'fait') continue;
      final id = e['id'];
      if (id is! String || id.isEmpty || parcoursDay(e['done_date']) == null) continue;
      // min(at, received_at): received_at is set by the server (not forgeable): a realisation dated in the future by the
      // client does not delay the freezing of the start date.
      final at = _instantKey(e['at']);
      if (at == null) continue;
      final rc = _instantKey(e['received_at']);
      final k = rc != null && rc.compareTo(at) < 0 ? rc : at;
      if (best == null || k.compareTo(best) < 0) best = k;
    }
    return best;
  }

  /// §9.4 Replays the farm journal (append-only, ordered): each entry accepted or refused, a refusal changes nothing; a
  /// `revert` applies the inverse of its target at its own position, under the same refusals (B2). Out-of-bounds values
  /// are refused exactly as on the server (SEC-PARC-27, 28); a parameter locked by the Structure answers
  /// `verrouille_structure` (SEC-PARC-41); a start date is frozen by the first realisation or a closed window (B3).
  static Map<String, dynamic> applyFarmAdjustments(Object? doc, Object? ctx, Object? journal) {
    if (!_valid(doc)) return _fail('invalid_parcours');
    final cur = _v(ctx, 'currency');
    if (cur is! String || !_currencyRe.hasMatch(cur)) return _fail('invalid_currency');
    final origin = parcoursDay(_v(ctx, 'start_date'));
    if (origin == null) return _fail('invalid_date');
    final d = doc as Map;
    final c = ctx as Map;
    final currency = cur;
    final maxPerso = _isInt(c['max_personal_tasks']) ? _int(c['max_personal_tasks']) : 20;
    final offset = _isInt(c['utc_offset_minutes']) ? _int(c['utc_offset_minutes']) : 0;
    final startDay = _isInt(c['start_day']) ? _int(c['start_day']) : 0;
    final firstDone = _instantKey(c['first_realisation_at']);
    final maxBack = _isInt(c['max_backdate_days']) ? _int(c['max_backdate_days']) : 7;
    final docParams = (d['params'] as List?) ?? const [];
    final docTasks = (d['tasks'] as List?) ?? const [];
    final docSteps = (d['health_steps'] as List?) ?? const [];
    final params = <String, Map>{for (final p in docParams) p['code'] as String: p as Map};
    final tasks = <String, Map>{for (final t in docTasks) t['code'] as String: t as Map};
    final steps = <String>{for (final s in docSteps) s['code'] as String};
    final last = _int(d['duration_days']) - 1;
    final defaults = <String, dynamic>{for (final p in docParams) p['code'] as String: _defaultValue(p as Map, currency)};
    final values = _clone(defaults) as Map<String, dynamic>;
    var start = origin;
    final events = <String, List<Map<String, dynamic>>>{};
    final milestones = <String, dynamic>{};
    final personal = <Map<String, dynamic>>[];
    final off = <String>{};
    final startEvents = <Map<String, dynamic>>[];
    final milestoneEvents = <Map<String, dynamic>>[];
    final accepted = <String>[];
    final rejected = <Map<String, dynamic>>[];
    final entries = journal is List ? journal : const [];
    final inverse = <String, Map<String, dynamic>>{}; // accepted entry id -> its inverse (revert)
    final reverted = <String>{};
    Object? windowOf(Object? code, Object? base) {
      final ev = code is String ? events[code] : null;
      return ev != null && ev.isNotEmpty ? ev.last['window'] : base;
    }

    Map<String, dynamic>? personalOf(Object? code) {
      for (final p in personal) {
        if (_same(p['code'], code)) return p;
      }
      return null;
    }

    // A6: effective instant of an entry = max(at, received_at) (server reception of the entry, else ctx.received_at for
    // the entry judged at reception; absent offline). An `at` older than max_backdate_days (business dates) than the
    // reception is refused `antidate`.
    ({String eff, bool back})? effective(Map x) {
      final at = _instantKey(_v(x, 'at'));
      if (at == null) return null;
      final rc = _instantKey(_v(x, 'received_at') ?? c['received_at']);
      if (rc == null) return (eff: at, back: false);
      return (eff: rc.compareTo(at) > 0 ? rc : at, back: businessDate(rc, offset)! - businessDate(at, offset)! > maxBack);
    }

    bool isStep(Object? code) => code is String && steps.contains(code);
    Map? taskOf(Object? code) => code is String ? tasks[code] : null;

    // Applies an entry (normal or inverse): the refusal reason (String) or the inverse entry (Map).
    Object apply(Map x) {
      switch (x['type']) {
        case 'param':
          final code = x['code'];
          final p = code is String ? params[code] : null;
          if (p == null) return 'inconnu';
          if (p['adjustable'] != true) return _truthy(p['locked_by_org']) ? 'verrouille_structure' : 'non_ajustable';
          final r = _paramValue(p, _v(x, 'value'), currency);
          if (r != null) return r;
          final before = _clone(values[code]);
          values[code as String] = _clone(x['value']);
          return {'type': 'param', 'code': code, 'value': before, '_restore': true};
        case 'start_date':
          final sda = d['start_date_adjust'];
          if (sda is! Map) return 'non_ajustable';
          final nd = parcoursDay(x['date']);
          final ef = effective(x);
          if (nd == null || ef == null) return 'type';
          if (ef.back) return 'antidate';
          // D-17 P-14: frozen by the first realisation only (no longer by the closing of a window); the move is a dated event
          // that applies only to the occurrences still open at its effective date (§9.6 rule 3).
          if (firstDone != null && ef.eff.compareTo(firstDone) >= 0) return 'fige';
          if (nd - origin < -_int(sda['max_days_before']) || nd - origin > _int(sda['max_days_after'])) return 'hors_bornes';
          for (final m in ((d['milestones'] as List?) ?? const []).cast<Map>()) {
            final md = parcoursDay(milestones[m['code']]);
            if (md != null && (md - (nd - startDay + _int(m['day']))).abs() > _int(m['max_shift_days'])) return 'jalon';
          }
          final before = start;
          start = nd;
          startEvents.add({'date': parcoursDate(businessDate(ef.eff, offset)!), 'day0': parcoursDate(nd - startDay), 'seq': x['_seq'] ?? 0});
          return {'type': 'start_date', 'date': parcoursDate(before)};
        case 'task_window':
          final code = x['task'];
          final t = taskOf(code);
          final pt = personalOf(code);
          if (t == null && pt == null) return isStep(code) ? 'non_ajustable' : 'inconnu';
          if (t != null && (_windowGuarded(t) || t['window_adjust'] is! Map)) return 'non_ajustable';
          final ef = effective(x);
          final b = x['before_days'];
          final a = x['after_days'];
          if (!_isInt(b) || !_isInt(a) || ef == null) return 'type';
          if (ef.back) return 'antidate';
          final atD = businessDate(ef.eff, offset)!;
          final maxB = t != null ? _int((t['window_adjust'] as Map)['before_max']) : 30;
          final maxA = t != null ? _int((t['window_adjust'] as Map)['after_max']) : 30;
          if ((b as num) < 0 || (a as num) < 0 || b > maxB || a > maxA) return 'hors_bornes';
          final Object? base = t != null ? t['window'] : pt?['window'];
          final Object before = windowOf(code, base) ?? const {'before_days': 0, 'after_days': 0};
          (events[code as String] ??= []).add({
            'date': atD,
            'window': {'before_days': b, 'after_days': a},
            'seq': x['_seq'] ?? 0,
          });
          return {'type': 'task_window', 'task': code, 'before_days': _v(before, 'before_days'), 'after_days': _v(before, 'after_days')};
        case 'task_add':
          if (d['allow_personal_tasks'] == false) return 'non_ajustable';
          final t = x['task'];
          if (t is! Map || t['code'] is! String || !_perso.hasMatch(t['code'] as String)) return 'type';
          final label = t['label'];
          if (label is! String || label.isEmpty || label.length > 280) return 'type';
          if (personalOf(t['code']) != null) return 'doublon';
          if (personal.length >= maxPerso) return 'limite';
          final hd = _isInt(t['day']);
          final he = _isInt(t['every_days']);
          if (hd == he || (t.containsKey('day') && !hd) || (t.containsKey('every_days') && !he)) return 'type';
          if (hd && ((t['day'] as num) < 0 || (t['day'] as num) > last)) return 'hors_bornes';
          final Object from = t['from_day'] ?? 0;
          final Object to = t['to_day'] ?? last;
          if (he) {
            if (!_isInt(from) || !_isInt(to)) return 'type';
            final ev = t['every_days'] as num;
            if (ev < 1 || ev > 365 || (from as num) < 0 || from > (to as num) || to > last) return 'hors_bornes';
          }
          if (t.containsKey('window')) {
            final w = t['window'];
            if (!(w is Map && _isInt(w['before_days']) && _isInt(w['after_days']))) return 'type';
          }
          final w = t['window'];
          if (_truthy(w)) {
            final b = (w as Map)['before_days'] as num;
            final a = w['after_days'] as num;
            if (b < 0 || a < 0 || b > 30 || a > 30) return 'hors_bornes';
          }
          personal.add({
            'code': t['code'],
            'label': label,
            if (hd) 'day': t['day'] else ...{'every_days': t['every_days'], 'from_day': from, 'to_day': to},
            'window': _clone(w ?? const {'before_days': 0, 'after_days': 0}),
            'category': _isSnake(t['category']) ? t['category'] : 'autre',
          });
          return {'type': 'task_remove', 'code': t['code']};
        case 'task_remove':
          final code = x['code'];
          final k = personal.indexWhere((y) => _same(y['code'], code));
          if (k < 0) return code is String && (tasks.containsKey(code) || steps.contains(code)) ? 'non_ajustable' : 'inconnu';
          final removed = personal.removeAt(k);
          final ev = events.remove(code);
          final wasOff = off.remove(code);
          return {'type': '_restore_personal', 'task': removed, 'events': ev, 'off': wasOff, 'index': k};
        case '_restore_personal':
          final task = x['task'] as Map<String, dynamic>;
          if (personalOf(task['code']) != null) return 'doublon';
          if (personal.length >= maxPerso) return 'limite';
          final index = x['index'] as int;
          personal.insert(index < personal.length ? index : personal.length, task);
          if (x['events'] != null) events[task['code'] as String] = x['events'] as List<Map<String, dynamic>>;
          if (x['off'] == true) off.add(task['code'] as String);
          return {'type': 'task_remove', 'code': task['code']};
        case 'reminder_off':
        case 'reminder_on':
          final code = x['task'];
          final t = taskOf(code);
          final pt = personalOf(code);
          if (t == null && pt == null) return isStep(code) ? 'non_ajustable' : 'inconnu';
          final rem = t?['reminder'];
          if (x['type'] == 'reminder_off' &&
              t != null &&
              (t['critical'] == true || _v(rem, 'enabled') != true || _v(rem, 'farm_can_disable') == false)) {
            return 'non_ajustable';
          }
          final was = off.contains(code);
          if (x['type'] == 'reminder_off') {
            off.add(code as String);
          } else {
            off.remove(code);
          }
          return {'type': was ? 'reminder_off' : 'reminder_on', 'task': code};
        case 'milestone':
        case '_milestone_clear':
          // Engine review J1: a milestone is a dated event (effective instant max(at, received_at), backdating checked)
          // applied only to the occurrences still open at its effective date; its date cannot be in the future.
          final m = _find(d['milestones'] ?? const [], _g(x, 'code'));
          if (m is! Map) return 'inconnu';
          final ef = effective(x);
          if (ef == null) return 'type';
          if (ef.back) return 'antidate';
          final effD = businessDate(ef.eff, offset)!;
          final mcode = m['code'] as String;
          final hadBefore = milestones.containsKey(mcode);
          final before = milestones[mcode];
          if (x['type'] == '_milestone_clear') {
            milestones.remove(mcode);
          } else {
            final md = parcoursDay(x['date']);
            if (md == null) return 'type';
            if (md > effD) return 'date_future';
            if ((md - (start - startDay + _int(m['day']))).abs() > _int(m['max_shift_days'])) return 'hors_bornes';
            milestones[mcode] = x['date'];
          }
          milestoneEvents.add({
            'date': parcoursDate(effD),
            'code': mcode,
            'value': x['type'] == '_milestone_clear' ? null : x['date'],
            'seq': x['_seq'] ?? 0,
          });
          return hadBefore ? {'type': 'milestone', 'code': mcode, 'date': before} : {'type': '_milestone_clear', 'code': mcode};
        default:
          return 'type_inconnu';
      }
    }

    for (var i = 0; i < entries.length; i++) {
      final x = entries[i];
      final id = x is Map && x['id'] is String ? x['id'] as String : '#$i';
      void reject(String reason) => rejected.add({'id': id, 'reason': reason});
      if (x is! Map) {
        reject('type_inconnu');
        continue;
      }
      if (x['id'] is! String || (x['id'] as String).isEmpty) {
        reject('id_invalide');
        continue;
      }
      final type = x['type'];
      if (type == 'revert') {
        // The inverse of its target, at ITS position with ITS timestamp and the same refusals (B2).
        final target = x['target'];
        final inv = target is String ? inverse[target] : null;
        if (inv == null || reverted.contains(target)) {
          reject('revert_invalide');
          continue;
        }
        final r = apply({...inv, 'at': _g(x, 'at'), 'received_at': _g(x, 'received_at'), '_seq': i});
        if (r is String) {
          reject(r);
          continue;
        }
        reverted.add(target as String);
        accepted.add(id);
        continue;
      }
      if (type is String && type.startsWith('_')) {
        reject('type_inconnu');
        continue;
      }
      final r = apply({...x, '_seq': i});
      if (r is String) {
        reject(r);
        continue;
      }
      inverse[id] = r as Map<String, dynamic>;
      accepted.add(id);
    }

    final windows = <String, dynamic>{
      for (final e in events.entries)
        if (e.value.isNotEmpty) e.key: _clone(e.value.last['window']),
    };
    Object baseWindow(String code) => tasks[code]?['window'] ?? personalOf(code)?['window'] ?? const {'before_days': 0, 'after_days': 0};
    // A1: written order = order of the parcours tasks, then of the personal tasks (never the key order of an object).
    bool isAdj(String code) {
      final ev = events[code];
      return (ev != null && ev.isNotEmpty && _canon(windows[code]) != _canon(baseWindow(code))) || off.contains(code);
    }

    final adjustedTasks = [
      for (final t in docTasks) t['code'] as String,
      for (final t in personal) t['code'] as String,
    ].where(isAdj);
    return {
      'ok': true,
      'values': values,
      'start_date': parcoursDate(start),
      'start_origin': parcoursDate(origin),
      'start_events': startEvents,
      'milestone_events': milestoneEvents,
      'windows': windows,
      'window_events': events,
      'milestones': milestones,
      'personal_tasks': personal,
      'reminders_off': off.toList(),
      'accepted': accepted,
      'rejected': rejected,
      'adjusted': {
        'params': [
          for (final p in docParams)
            if (_canon(values[p['code']]) != _canon(defaults[p['code']])) p['code'],
        ],
        'tasks': adjustedTasks.toList(),
        'start_date': start != origin,
      },
    };
  }

  /// §9.4 ter Canonical order of the journal (Q-PARC-MS01-02): the engine replays the journal in the order received;
  /// server and mobile pass it in THIS order: `at` normalised to the millisecond, then id (code unit order); an entry
  /// whose `at` is unreadable comes after, in its original order. Explicit tie-break (Dart's List.sort is not stable).
  static List<Object?> canonicalJournal(Object? entries) {
    final list = [
      for (final (i, e) in (entries is List ? entries : const []).indexed)
        (e: e, i: i, at: e is Map ? _instantKey(e['at']) : null, id: e is Map && e['id'] is String ? e['id'] as String : ''),
    ];
    list.sort((x, y) {
      if ((x.at == null) != (y.at == null)) return x.at == null ? 1 : -1;
      if (x.at != null && x.at != y.at) return x.at!.compareTo(y.at!);
      if (x.at != null && x.id != y.id) return x.id.compareTo(y.id);
      return x.i.compareTo(y.i);
    });
    return [for (final x in list) x.e];
  }

  /// §9.5 Phase of a business date for an enrollment.
  static Map<String, dynamic> phaseOn(Object? doc, Object? enrollment, Object? date) {
    final b = _enrollment(doc, enrollment);
    if (b is String) return _fail(b);
    final e = b as _Enrollment;
    final t = parcoursDay(date);
    if (t == null) return _fail('invalid_date');
    final d = doc as Map;
    final day = t - e.day0;
    final status = t < e.s ? 'avant' : (day >= _int(d['duration_days']) ? 'termine' : 'en_cours');
    final p = status == 'en_cours' ? _phaseAt(d, day) : null;
    return {
      'ok': true,
      'day': day,
      'day0_date': parcoursDate(e.day0),
      'status': status,
      'phase': p?['code'],
      'phase_index': p == null ? null : (d['phases'] as List).indexOf(p),
      'day_in_phase': p == null ? null : day - _int(p['from_day']),
      'days_left_in_phase': p == null ? null : _int(p['to_day']) - day,
    };
  }

  /// §9.6 Generates every occurrence (P-10) with its stable key `<code>#<n>`, window and computed status.
  /// Deterministic and idempotent; order: due date, then generation rank (explicit tie-break, stable at any size).
  static Map<String, dynamic> generateTasks(Object? doc, Object? enrollment, Object? adj, Object? entries, Object? ctx) {
    final bx = _enrollment(doc, enrollment);
    if (bx is String) return _fail(bx);
    final b = bx as _Enrollment;
    final today = parcoursDay(_v(ctx, 'today'));
    if (today == null) return _fail('invalid_date');
    final closedRaw = _v(enrollment, 'closed_on');
    final closed = closedRaw == null ? null : parcoursDay(closedRaw);
    if (closedRaw != null && closed == null) return _fail('invalid_date');
    final d = doc as Map;
    final c = ctx as Map;
    // Engine review (a): `adj` read defensively (a forged shape = neutral value), never an exception.
    final a = adj is Map ? adj : const <String, dynamic>{};
    List strs(Object? v) => v is List ? v.whereType<String>().toList() : const [];
    final aValues = a['values'] is Map ? a['values'] as Map : const {};
    final aEvents = a['window_events'] is Map ? a['window_events'] as Map : const {};
    final aAdjTasks = strs(_v(a['adjusted'], 'tasks'));
    final aOff = strs(a['reminders_off']);
    final aPersonal = a['personal_tasks'] is List ? a['personal_tasks'] as List : const [];
    final aAdjParams = strs(_v(a['adjusted'], 'params'));
    // D-17 P-14: start date moves, dated events (business date of the effect, new day 0, rank in the journal).
    final startEvs = <(int, int, Object?)>[
      for (final e in a['start_events'] is List ? a['start_events'] as List : const [])
        if (e is Map && parcoursDay(e['date']) != null && parcoursDay(e['day0']) != null) (parcoursDay(e['date'])!, parcoursDay(e['day0'])!, e['seq']),
    ];
    final so = parcoursDay(a['start_origin']);
    final sdRaw = _v(enrollment, 'start_day');
    final int? originDay0 = startEvs.isNotEmpty && so != null ? so - (_isInt(sdRaw) ? _int(sdRaw) : 0) : null;
    final optional = c['optional_statuses'] is List ? c['optional_statuses'] as List : const [];
    final offset = _isInt(c['utc_offset_minutes']) ? _int(c['utc_offset_minutes']) : 0;
    final maxBack = _isInt(c['max_backdate_days']) ? _int(c['max_backdate_days']) : 7;
    // Point 6 (D-17 P-12): a step whose disease falls under a `mandatory` protocol of the country applicable to the subject
    // is critical whatever the parcours (codes given by the caller from the resolved stack; no disease named here).
    final md = c['mandatory_diseases'];
    final mandatory = <String>{if (md is List) ...md.whereType<String>()};
    final last = _int(d['duration_days']) - 1;
    final lead = d['lead_days'] == null ? 0 : _int(d['lead_days']);
    final phases = d['phases'] as List;

    // Milestones: only through dated events (milestone_events, engine review J1); a milestone table without events (forged
    // or old adj) is ignored. The shift uses the day 0 and the milestones known BY THE OCCURRENCE.
    final docMs = <(String, int)>[
      for (final m in ((d['milestones'] as List?) ?? const []).cast<Map>()) (m['code'] as String, _int(m['day'])),
    ];
    final msEvs = <(int, String, int?, Object?)>[
      for (final e in a['milestone_events'] is List ? a['milestone_events'] as List : const [])
        if (e is Map &&
            parcoursDay(e['date']) != null &&
            e['code'] is String &&
            ((e.containsKey('value') && e['value'] == null) || parcoursDay(e['value']) != null))
          (parcoursDay(e['date'])!, e['code'] as String, e['value'] == null ? null : parcoursDay(e['value']), e['seq']),
    ];
    int shift(int day, int d0, Map<String, int>? msNow) {
      if (msNow == null || msNow.isEmpty) return 0;
      var k = 0;
      for (final (code, md) in docMs) {
        final v = msNow[code];
        if (md <= day && v != null) k = v - (d0 + md);
      }
      return k;
    }

    final occ = <_Occ>[];
    // [days]: (day of the parcours, rank in the WHOLE series) pairs; the rank makes the stable key.
    void push(Object? code, String kind, List<(int, int)> days, Object? win, _Extra extra) {
      final baseBefore = _okWindow(win) ? _int((win as Map)['before_days']) : 0;
      final baseAfter = _okWindow(win) ? _int((win as Map)['after_days']) : 0;
      // B3 and D-17 P-14: window events (of this source) and start date events, in order (effective date, then rank in the
      // journal, window events first at a tie); each applies only if the occurrence is not closed at its date; at the
      // first closed occurrence nothing more applies (no requalification).
      // Tie of the same effective date and rank (forged adj): start date, then milestone, then window (KIND_ORDER).
      final evs = <_Ev>[];
      final wl = code is String && aEvents[code] is List ? aEvents[code] as List : const [];
      for (final ev in wl) {
        if (ev is! Map || !_isInt(ev['date']) || !_okWindow(ev['window'])) continue;
        evs.add(_Ev(2, _int(ev['date']), _isInt(ev['seq']) ? _int(ev['seq']) : 0, evs.length, window: ev['window'] as Map));
      }
      if (originDay0 != null) {
        for (final (date, day0, seq) in startEvs) {
          evs.add(_Ev(0, date, _isInt(seq) ? _int(seq) : 0, evs.length, day0: day0));
        }
      }
      for (final (date, mcode, value, seq) in msEvs) {
        evs.add(_Ev(1, date, _isInt(seq) ? _int(seq) : 0, evs.length, mcode: mcode, mvalue: value));
      }
      evs.sort((x, y) => x.date != y.date
          ? x.date.compareTo(y.date)
          : x.seq != y.seq
              ? x.seq.compareTo(y.seq)
              : x.kind != y.kind
                  ? x.kind.compareTo(y.kind)
                  : x.order.compareTo(y.order));
      for (final (day, rank) in days) {
        if (day < b.sd || day > last) continue;
        var d0 = originDay0 ?? b.day0;
        var before = baseBefore;
        var after = baseAfter;
        var frozen = false;
        Map<String, int>? msNow;
        for (var i = 0; i < evs.length; i++) {
          final ev = evs[i];
          if (d0 + day + shift(day, d0, msNow) + after < ev.date) {
            for (var j = i; j < evs.length && !frozen; j++) {
              frozen = evs[j].kind == 0 && evs[j].day0 != d0;
            }
            break;
          }
          if (ev.kind == 2) {
            before = _int(ev.window!['before_days']);
            after = _int(ev.window!['after_days']);
          } else if (ev.kind == 0) {
            d0 = ev.day0!;
          } else if (ev.mvalue == null) {
            msNow?.remove(ev.mcode);
          } else {
            (msNow ??= <String, int>{})[ev.mcode!] = ev.mvalue!;
          }
        }
        final due = d0 + day + shift(day, d0, msNow);
        occ.add(_Occ(occ.length, '${_str(code)}#$rank', code, rank, kind, day, due, due - before, due + after, before, after,
            _phaseAt(d, day)?['code'] as String?, extra, frozen));
        if (occ.length > kParcoursMaxOccurrences) throw const _TooMany();
      }
    }

    // ENGINES §9.6 (parity decision): `every_days` outside 1..365 or non-integer bounds -> NO occurrence; the series is
    // bounded to [start_day, last day] without changing the keys (rank in the whole series).
    List<(int, int)> range(Object? from, Object? to, Object? every) {
      if (!_isInt(from) || !_isInt(to) || !_isInt(every)) return const [];
      final f = _int(from), t = _int(to), e = _int(every);
      if (e < 1 || e > 365) return const [];
      final end = t < last ? t : last;
      final k0 = f >= b.sd ? 0 : ((b.sd - f) / e).ceil();
      return [for (var k = k0; f + k * e <= end; k++) (f + k * e, k)];
    }

    String reminderOf(Map t, bool critical) {
      if (_listHas(aOff, t['code']) && !critical) return 'aucun';
      final rem = t['reminder'];
      if (_v(rem, 'enabled') == true) return _v(rem, 'channel_class') == 'externe' ? 'externe' : 'app';
      return critical ? 'app' : 'aucun';
    }

    try {
      for (final t in ((d['tasks'] as List?) ?? const []).cast<Map>()) {
        Map? ph;
        if (_truthy(t['phase'])) {
          for (final p in phases) {
            if (p['code'] == t['phase']) {
              ph = p as Map;
              break;
            }
          }
        }
        final List<(int, int)> days;
        if (_isInt(t['day'])) {
          days = [(_int(t['day']), 0)];
        } else if (_truthy(t['day_param'])) {
          days = [(_paramDay(d, t['day_param'], aValues) + _dayOffset(t), 0)];
        } else {
          days = range(t['from_day'] ?? (ph != null ? ph['from_day'] : -lead), t['to_day'] ?? (ph != null ? ph['to_day'] : last),
              t['every_days']);
        }
        final critical = t['critical'] == true;
        final ll = t['late_limit_days'];
        push(
            t['code'],
            'tache',
            days,
            t['window'],
            _Extra(
              critical: critical,
              hasCategory: t.containsKey('category'),
              category: t['category'],
              reminder: reminderOf(t, critical),
              lateLimit: _isInt(ll) ? _int(ll) : null,
              ajuste: _listHas(aAdjTasks, t['code']) ||
                  _listHas(aOff, t['code']) ||
                  (t.containsKey('day_param') && _listHas(aAdjParams, t['day_param'])),
            ));
      }
      for (final s in ((d['health_steps'] as List?) ?? const []).cast<Map>()) {
        final sl = s['late_limit_days'];
        push(
            s['code'],
            'soin',
            [(_stepDay(d, s, aValues), 0)],
            s['window'],
            _Extra(
                critical: s['critical'] != false || mandatory.contains(s['disease']),
                hasCategory: true,
                category: 'sante',
                reminder: 'protocole',
                lateLimit: _isInt(sl) ? _int(sl) : null,
                ajuste: false));
      }
      for (final t in aPersonal.whereType<Map>()) {
        if (t['code'] is! String || !_perso.hasMatch(t['code'] as String)) continue; // forged personal task: ignored
        final days = _isInt(t['day']) ? [(_int(t['day']), 0)] : range(t['from_day'], t['to_day'], t['every_days']);
        push(t['code'], 'perso', days, t['window'],
            _Extra(critical: false, hasCategory: true, category: t['category'], reminder: _listHas(aOff, t['code']) ? 'aucun' : 'app', ajuste: true));
      }
    } on _TooMany {
      return _fail('too_many_occurrences');
    }
    // Explicit tie-break (Dart's List.sort is not stable): due date, then generation rank.
    occ.sort((x, y) => x.due != y.due ? x.due.compareTo(y.due) : x.seq.compareTo(y.seq));

    final byKey = <String, _Occ>{for (final o in occ) o.key: o};
    final ignored = <Map<String, dynamic>>[];
    final orphans = <String>[];
    final latest = <String, (String, Map)>{};
    final valids = <String, List<(String, Map)>>{};
    final retired = <String, String>{};
    final list = entries is List ? entries : const [];
    for (var i = 0; i < list.length; i++) {
      final en = list[i];
      void ig(String reason) => ignored.add({'index': i, 'reason': reason});
      if (en is! Map || en['key'] is! String) {
        ig('cle_invalide');
        continue;
      }
      final eid = en['id'];
      if (eid is! String || eid.isEmpty) {
        ig('id_invalide');
        continue;
      }
      final at = _instantKey(en['at']);
      if (at == null) {
        ig('horodatage_invalide');
        continue;
      }
      final key = en['key'] as String;
      final o = byKey[key];
      if (o == null) {
        if (!orphans.contains(key)) orphans.add(key);
        continue;
      }
      final state = en['state'];
      if (state == 'fait') {
        final dd = parcoursDay(en['done_date']);
        if (dd == null) {
          ig('date_invalide');
          continue;
        }
        if (dd > today) {
          ig('date_future');
          continue;
        }
        // Point 11: at most max_backdate_days before the business date of the entry, never after it.
        final da = businessDate(en['at'], offset)!;
        if (dd > da) {
          ig('date_future');
          continue;
        }
        if (da - dd > maxBack) {
          ig('antidate');
          continue;
        }
        if (dd < b.s) {
          ig('avant_demarrage');
          continue;
        }
      } else if (state == 'retire') {
        // Review v2 point 6: withdrawal of a mistaken realisation (reason required), allowed on a critical task; NOT a
        // cancellation: the occurrence becomes "not done" again and its status is recomputed.
        if (!kParcoursReasons.contains(en['reason'])) {
          ig('motif_requis');
          continue;
        }
        final r0 = retired[key];
        if (r0 == null || at.compareTo(r0) > 0) retired[key] = at;
        continue;
      } else if (state == 'annule' || state == 'reporte') {
        if (!kParcoursReasons.contains(en['reason'])) {
          ig('motif_requis');
          continue;
        }
        if (state == 'annule' && o.extra.critical) {
          ig('critique');
          continue;
        }
        if (state == 'reporte') {
          if (!_listHas(optional, 'reportee')) {
            ig('statut_inactif');
            continue;
          }
          final nd = parcoursDay(en['new_date']);
          if (nd == null) {
            ig('date_invalide');
            continue;
          }
          // Point 10: postponement bounded to [business date of the entry, last day of the parcours].
          if (nd < businessDate(en['at'], offset)! || nd > b.day0 + last) {
            ig('report_hors_bornes');
            continue;
          }
          if (o.extra.critical && (nd < o.ws || nd > o.we)) {
            ig('critique');
            continue;
          }
        }
      } else {
        ig('etat_invalide');
        continue;
      }
      (valids[key] ??= []).add((at, en));
    }
    // B4: only a VALID entry counts; at equal `at`, the greatest id (code unit order): independent of the order of the
    // lines. Point 6: a `fait` entry older than the last `retire` of the key no longer counts.
    final voided = <String>{};
    for (final e in valids.entries) {
      final rt = retired[e.key];
      (String, Map)? best;
      for (final v in e.value) {
        if (rt != null && v.$2['state'] == 'fait' && v.$1.compareTo(rt) < 0) {
          voided.add(e.key);
          continue;
        }
        if (best == null) {
          best = v;
        } else {
          final cmp = v.$1.compareTo(best.$1);
          if (cmp > 0 || (cmp == 0 && (v.$2['id'] as String).compareTo(best.$2['id'] as String) > 0)) best = v;
        }
      }
      if (best != null) latest[e.key] = best;
    }

    final dates = <int, String>{};
    String dateOf(int n) => dates[n] ??= parcoursDate(n);
    final out = <Map<String, dynamic>>[];
    for (final o in occ) {
      final x = o.extra;
      final r = ParcoursOccurrence._(o.key, o.code, o.n, o.kind, o.day, dateOf(o.due), dateOf(o.ws), dateOf(o.we), o.phase,
          x.critical, x.hasCategory, x.category, x.reminder, x.ajuste);
      out.add(r);
      final en = latest[o.key]?.$2;
      if (o.startFrozen) r['start_frozen'] = true;
      if (voided.contains(o.key)) r['realisation_retiree'] = true;
      final state = en?['state'];
      if (state == 'fait') {
        final snap = en!['window_snapshot'];
        final snapOk = snap is Map && parcoursDay(snap['start']) != null && parcoursDay(snap['end']) != null;
        final ws = snapOk ? parcoursDay(snap['start'])! : o.ws;
        final we = snapOk ? parcoursDay(snap['end'])! : o.we;
        final dd = parcoursDay(en['done_date'])!;
        r['done_date'] = en['done_date'];
        final ecart = dd < ws ? dd - ws : (dd > we ? dd - we : 0);
        r['ecart_jours'] = ecart;
        r['status'] = ecart == 0 ? 'realisee_dans_les_delais' : 'realisee_hors_delais';
        if (x.lateLimit != null && ecart > x.lateLimit!) {
          r['status'] = 'non_realisee';
          r['trop_tard'] = true;
        }
        continue;
      }
      if (state == 'annule') {
        r['status'] = 'annulee';
        r['reason'] = en!['reason'];
        continue;
      }
      var ws = o.ws;
      var we = o.we;
      var reportee = false;
      if (state == 'reporte') {
        final nd = parcoursDay(en!['new_date'])!;
        ws = nd - o.before;
        we = nd + o.after;
        reportee = true;
        r['reportee'] = true;
        r['due_date'] = en['new_date'];
        r['window_start'] = dateOf(ws);
        r['window_end'] = dateOf(we);
        r['reason'] = en['reason'];
      }
      if (closed != null && we >= closed) {
        r['status'] = 'sans_objet';
        r['reason'] = 'lot_cloture';
        continue;
      }
      if (c['suspended'] == true && o.kind == 'soin' && ws > today) {
        r['status'] = 'sans_objet';
        r['reason'] = 'version_suspendue';
        continue;
      }
      final status = today < ws ? (reportee ? 'reportee' : 'a_venir') : (today <= we ? 'en_cours' : 'non_realisee');
      r['status'] = status;
      // D-17 P-13: an unmade occurrence past its window stays catchable ("En retard") while today <= window end +
      // late_limit_days (no limit: until the end of the parcours); beyond, "Pas faite".
      if (status == 'non_realisee') r['rattrapable'] = x.lateLimit != null ? today - we <= x.lateLimit! : today <= b.day0 + last;
    }
    return {'ok': true, 'day0_date': dateOf(b.day0), 'occurrences': out, 'ignored_entries': ignored, 'orphans': orphans};
  }

  /// §9.6 bis Version switch (review v2 point 16): an entry entered BEFORE [switchedAt] carries a key of the old version
  /// and is attached to the occurrence of the new version with the SAME code and the SAME parcours day (`previous_key`
  /// kept); without a match it becomes an orphan (kept, never deleted, never attached elsewhere). Later entries are kept.
  static Map<String, dynamic> remapEntries(Object? oldDoc, Object? newDoc, Object? enrollment, Object? adjOld, Object? adjNew,
      Object? entries, Object? switchedAt) {
    final sw = _instantKey(switchedAt);
    if (sw == null) return _fail('invalid_date');
    const ctx = {'today': '9999-12-31'};
    final go = generateTasks(oldDoc, enrollment, adjOld, const [], ctx);
    if (go['ok'] != true) return go;
    final gn = generateTasks(newDoc, enrollment, adjNew, const [], ctx);
    if (gn['ok'] != true) return gn;
    final oldDay = <String, String>{for (final o in (go['occurrences'] as List).cast<Map>()) o['key'] as String: '${_str(o['code'])}@${o['day']}'};
    final newKey = <String, String>{for (final o in (gn['occurrences'] as List).cast<Map>()) '${_str(o['code'])}@${o['day']}': o['key'] as String};
    final out = <Object?>[];
    final orphans = <Object?>[];
    // Orphan entries are NOT in `entries` (they count for no occurrence); they are returned apart, intact, in
    // `orphan_entries` (never deleted).
    final orphanEntries = <Object?>[];
    for (final e in entries is List ? entries : const []) {
      final at = e is Map ? _instantKey(e['at']) : null;
      if (e is! Map || at == null || at.compareTo(sw) >= 0) {
        out.add(e);
        continue;
      }
      final key = e['key'];
      final k = key is String && oldDay[key] != null ? newKey[oldDay[key]] : null;
      if (k == null) {
        if (!_listHas(orphans, key)) orphans.add(key);
        orphanEntries.add(e);
        continue;
      }
      out.add(k == key ? e : {...e, 'key': k, 'previous_key': key});
    }
    return {'ok': true, 'entries': out, 'orphans': orphans, 'orphan_entries': orphanEntries};
  }

  /// §9.4 bis Preview of a start date move (D-17 P-14): BEFORE validation, the occurrences still open at the effective
  /// date that would be closed (non_realisee) after the move, or the refusal the journal would give.
  static Map<String, dynamic> previewStartDate(Object? doc, Object? ctx, Object? journal, Object? candidate) {
    final j = journal is List ? journal : const [];
    final a1 = applyFarmAdjustments(doc, ctx, j);
    if (a1['ok'] != true) return a1;
    // Candidate: { date, at, received_at? } (move) or { revert: <id of a start_date entry>, at, received_at? } (revert of a
    // move, which can close windows too).
    final c0 = <String, dynamic>{
      if (candidate is Map)
        for (final e in candidate.entries)
          if (e.key is String) e.key as String: e.value,
    };
    final entry = c0['revert'] is String
        ? <String, dynamic>{'id': '__apercu', 'type': 'revert', 'target': c0['revert'], 'at': c0['at'], 'received_at': c0['received_at']}
        : <String, dynamic>{...c0, 'id': '__apercu', 'type': 'start_date'};
    final a2 = applyFarmAdjustments(doc, ctx, [...j, entry]);
    for (final r in (a2['rejected'] as List).cast<Map>()) {
      if (r['id'] == '__apercu') return {'ok': true, 'accepted': false, 'reason': r['reason'], 'closing': const []};
    }
    final c = ctx as Map;
    final off = _isInt(c['utc_offset_minutes']) ? _int(c['utc_offset_minutes']) : 0;
    final k1 = _instantKey(entry['at'])!;
    final k2 = _instantKey(entry['received_at'] ?? c['received_at']);
    final today = parcoursDate(businessDate(k2 != null && k2.compareTo(k1) > 0 ? k2 : k1, off)!);
    final sd = _isInt(c['start_day']) ? _int(c['start_day']) : 0;
    final g1 = generateTasks(doc, {'start_date': a1['start_date'], 'start_day': sd}, a1, const [], {'today': today});
    final g2 = generateTasks(doc, {'start_date': a2['start_date'], 'start_day': sd}, a2, const [], {'today': today});
    if (g1['ok'] != true) return g1;
    if (g2['ok'] != true) return g2;
    final before = <Object?, Map>{for (final o in (g1['occurrences'] as List).cast<Map>()) o['key']: o};
    return {
      'ok': true,
      'accepted': true,
      'closing': [
        for (final o in (g2['occurrences'] as List).cast<Map>())
          if (o['status'] == 'non_realisee' && before[o['key']] != null && before[o['key']]!['status'] != 'non_realisee')
            {'key': o['key'], 'due_date_before': before[o['key']]!['due_date'], 'due_date_after': o['due_date'], 'critical': o['critical']},
      ],
    };
  }

  /// §9.7 Health steps as a `vaccination_protocol` for the reminder engine (§2), reference = start date (day 0).
  static Map<String, dynamic> healthProtocol(Object? doc, Object? diseases, [Object? closedSteps, Object? values]) {
    if (!_valid(doc)) return _fail('invalid_parcours');
    final d = doc as Map;
    final known = diseases is List ? diseases : null;
    final steps = <Map<String, dynamic>>[];
    final ignored = <Map<String, dynamic>>[];
    for (final s in ((d['health_steps'] as List?) ?? const []).cast<Map>()) {
      if (known != null && !_listHas(known, s['disease'])) {
        ignored.add({'step': s['code'], 'reason': 'maladie_inconnue'});
        continue;
      }
      // D-17 P-14: a step whose occurrence was closed before a start date move (start_frozen): the reminder engine does not
      // recompute it with the new reference date.
      if (closedSteps is List && _listHas(closedSteps, s['code'])) {
        ignored.add({'step': s['code'], 'reason': 'close'});
        continue;
      }
      steps.add({
        'code': s['code'],
        'disease': s['disease'],
        // A step following a parameter: day = adjusted value (integer in [min, max], else default) + day_param_offset.
        if (_truthy(s['day_param'])) 'offset_days': _stepDay(d, s, values is Map ? values : const {}) else if (s.containsKey('offset_days')) 'offset_days': s['offset_days'],
        for (final k in const ['route', 'withdrawal_meat_days', 'withdrawal_eggs_days', 'withdrawal_milk_days'])
          if (s.containsKey(k)) k: s[k],
      });
    }
    final species = _g(d['subject'], 'species');
    return {
      'ok': true,
      'protocol': {
        'kind': 'vaccination_protocol',
        'code': 'parcours.${_str(d['code'])}',
        if (!identical(species, _u)) 'species': species,
        'reference': 'start_date',
        'mandatory': false,
        'steps': steps,
        if (d.containsKey('production_type')) 'production_type': d['production_type'],
      },
      'ignored': ignored,
    };
  }

  /// §9.8 Reminder dates of the task occurrences in `[today, today + 7]` (quotas and quiet hours: the scheduler).
  static Map<String, dynamic> taskReminders(Object? occurrences, Object? policy, Object? today, [Object? closedOn]) {
    final t = parcoursDay(today);
    if (t == null) return _fail('invalid_date');
    // Point 4: closed lot -> nothing sent after the closing date (business date; missing or null = open lot).
    final closed = closedOn == null ? null : parcoursDay(closedOn);
    if (closedOn != null && closed == null) return _fail('invalid_date');
    final r = _v(policy, 'reminders');
    // Engine review (b): a missing or invalid key of the policy -> that moment is ignored (never NaN nor an implicit 0);
    // no max_relances_per_task -> no follow-up.
    bool nat(Object? v) => _isInt(v) && (v as num) >= 0 && v <= 30;
    final mr = _v(_v(policy, 'limits'), 'max_relances_per_task');
    final maxRel = _isInt(mr) && (mr as num) >= 0 ? _int(mr) : 0;
    // Policy read once (hot loop over every occurrence of the lot).
    final bo = _v(r, 'before_open_days');
    final open = nat(bo);
    final beforeOpen = open ? _int(bo) : 0;
    final atClose = _v(r, 'at_close') == true;
    final acd = _v(r, 'after_close_days');
    final late = nat(acd) && (acd as num) > 0 && maxRel > 0;
    final esc = _v(r, 'escalation');
    final escOn = esc is Map && nat(esc['after_close_days']);
    final escCriticalOnly = escOn && esc['critical_only'] == true;
    final escDays = escOn ? _int(esc['after_close_days']) : 0;
    final escAfterLate = maxRel > 1;
    final out = <(Map<String, dynamic>, int, int, int)>[];
    final occ = occurrences is List ? occurrences : const [];
    final dates = <int, String>{};
    final taken = <int>[];
    for (var idx = 0; idx < occ.length; idx++) {
      final o = occ[idx];
      if (o is! Map) continue;
      final cls = o['reminder'];
      if (cls != 'app' && cls != 'externe') continue;
      final st = o['status'];
      if (st != 'a_venir' && st != 'en_cours' && st != 'reportee' && st != 'non_realisee') continue;
      if (o['trop_tard'] == true) continue; // point 3: already done (too late), nothing left to remind
      final ws = parcoursDay(o['window_start']);
      final we = parcoursDay(o['window_end']);
      if (ws == null || we == null) continue;
      taken.clear();
      void offer(String moment, int m, int day, Object? klass) {
        // One reminder per date and per key, inside [today, today + 7].
        // Closed lot: nothing after closed_on; neither follow-up nor escalation on that very day (review v2 point 5).
        if (day < t || day > t + 7 || taken.contains(day)) return;
        if (closed != null && (day > closed || (day == closed && (m == 2 || m == 3)))) return;
        taken.add(day);
        out.add((
          {'key': o['key'], 'moment': moment, 'send_date': dates[day] ??= parcoursDate(day), 'channel_class': klass, 'critical': o['critical']},
          idx,
          m,
          day,
        ));
      }

      if (open) offer('ouverture', 0, ws - beforeOpen, cls);
      if (atClose && we > ws) offer('fermeture', 1, we, cls);
      if (late) offer('retard', 2, we + _int(acd), cls);
      if (escOn && o['kind'] != 'perso' && (o['critical'] == true || !escCriticalOnly) && (late ? escAfterLate : maxRel > 0)) {
        offer('escalade', 3, we + escDays, 'externe');
      }
    }
    out.sort((x, y) => x.$4 != y.$4 ? x.$4.compareTo(y.$4) : (x.$2 != y.$2 ? x.$2.compareTo(y.$2) : x.$3.compareTo(y.$3)));
    return {'ok': true, 'reminders': [for (final x in out) x.$1]};
  }

  /// §9.9 Execution report: counts and rates per status, by phase and by category (sorted codes, null phase `_`).
  static Map<String, dynamic> executionReport(Object? occurrences, Object? policy) {
    // Engine review (b): grave_delay_days missing or invalid -> no count of serious delays (`grave: null`).
    final gd = _v(policy, 'grave_delay_days');
    final int? grave = _isInt(gd) && (gd as num) >= 1 ? _int(gd) : null;
    final occ = (occurrences is List ? occurrences : const []).whereType<Map>().toList();
    Map<String, dynamic> metrics(List<Map> list) {
      final by = <String, dynamic>{for (final s in kParcoursTaskStatuses) s: 0};
      var lateSum = 0, lateN = 0, crit = 0, g = 0, adj = 0;
      for (final o in list) {
        final s = _str(_g(o, 'status'));
        by[s] = by[s] is int ? (by[s] as int) + 1 : null;
        final ecart = o['ecart_jours'];
        if (s == 'realisee_hors_delais' && _gt(ecart, 0)) {
          lateSum += _int(ecart);
          lateN++;
          if (grave != null && _num(ecart) >= grave) g++;
        }
        if (s == 'non_realisee') {
          g++;
          if (_truthy(o['critical'])) crit++;
        }
        if (_truthy(o['ajuste'])) adj++;
      }
      final den = (by['realisee_dans_les_delais'] as int) + (by['realisee_hors_delais'] as int) + (by['non_realisee'] as int);
      return {
        'total': list.length,
        'by_status': by,
        'on_time_bp': den != 0 ? _roundDiv(10000 * (by['realisee_dans_les_delais'] as int), den) : null,
        'late_mean_tenths': lateN != 0 ? _roundDiv(10 * lateSum, lateN) : null,
        'critical_missed': crit,
        'grave': grave == null ? null : g,
        'adjusted': adj,
      };
    }

    Map<String, dynamic> group(String field) {
      final m = <String, List<Map>>{};
      for (final o in occ) {
        final v = o[field];
        final k = v == null ? '_' : _str(v);
        (m[k] ??= []).add(o);
      }
      final keys = m.keys.toList()..sort();
      return {for (final k in keys) k: metrics(m[k]!)};
    }

    return {'ok': true, ...metrics(occ), 'by_phase': group('phase'), 'by_category': group('category')};
  }

  /// §9.10 Forecast budget in integer minor units of [currency] (never a float amount).
  static Map<String, dynamic> budget(Object? doc, Object? values, Object? count, Object? currency) {
    if (!_valid(doc)) return _fail('invalid_parcours');
    if (!_isInt(count) || (count as num) < 1 || count > 10000000) return _fail('invalid_count');
    final d = doc as Map;
    final n = _int(count);
    var finalCount = n;
    final loss = d['budget_loss_param'];
    if (_truthy(loss)) {
      final v = _v(values, loss as String);
      if (!_dec(v, 2) || (v as num) < 0 || v > 100) return _fail('invalid_loss');
      finalCount = n - _roundDiv(n * _jsRound(v * 100), 10000);
    }
    final lines = <Map<String, dynamic>>[];
    final missing = <Object?>[];
    var cost = 0, revenue = 0;
    for (final l in ((d['budget_lines'] as List?) ?? const []).cast<Map>()) {
      final q = l['quantity'] ?? _v(values, _str(l['quantity_param'])); // A2: null is absent
      if (!_dec(q, 3) || (q as num) < 0) return {'ok': false, 'error': 'invalid_quantity', 'line': l['code']};
      final qm = _jsRound(q * 1000);
      final base = l['basis'] == 'sujet_initial' ? n : (l['basis'] == 'sujet_final' ? finalCount : 1);
      final price = _v(values, _str(l['price_param']));
      if (price is! Map || price['currency'] != currency || !_isInt(price['amount_minor'])) {
        lines.add({'code': l['code'], 'kind': l['kind'], 'quantity_milli': qm, 'base_count': base, 'amount_minor': null});
        missing.add(l['code']);
        continue;
      }
      final a1 = _mul(qm, base);
      final a2 = a1 == null ? null : _mul(a1, _int(price['amount_minor']));
      if (a2 == null) return {'ok': false, 'error': 'overflow', 'line': l['code']};
      final amount = _roundDiv(a2, 1000);
      if (l['kind'] == 'cout') {
        cost += amount;
      } else {
        revenue += amount;
      }
      if (cost > _maxSafe || revenue > _maxSafe) return {'ok': false, 'error': 'overflow', 'line': l['code']};
      lines.add({'code': l['code'], 'kind': l['kind'], 'quantity_milli': qm, 'base_count': base, 'amount_minor': amount});
    }
    final done = missing.isEmpty;
    final margin = done ? revenue - cost : null;
    return {
      'ok': true,
      'currency': currency,
      'count': n,
      'final_count': finalCount,
      'lines': lines,
      'missing': missing,
      'cost_minor': done ? cost : null,
      'revenue_minor': done ? revenue : null,
      'margin_minor': margin,
      'margin_per_subject_minor': done ? _roundDivSigned(margin!, n) : null,
    };
  }

  /// §9.11 Target of an indicator on a day: linear interpolation of its curve (bounded at the ends), else `target`.
  static num? targetOn(Object? kpi, Object? day) {
    final c = _v(kpi, 'curve');
    final dd = _num(day);
    if (c is List && c.length >= 2) {
      num dayOf(int i) => _num(_v(c[i], 'day'));
      Object? valueOf(int i) => _v(c[i], 'value');
      if (dd <= dayOf(0)) return valueOf(0) as num?;
      if (dd >= dayOf(c.length - 1)) return valueOf(c.length - 1) as num?;
      for (var i = 0; i < c.length - 1; i++) {
        if (dd == dayOf(i)) return valueOf(i) as num?;
        if (dd < dayOf(i + 1)) {
          final v0 = valueOf(i) as num;
          final v1 = valueOf(i + 1) as num;
          return v0 + ((v1 - v0) * ((day as num) - dayOf(i))) / (dayOf(i + 1) - dayOf(i));
        }
      }
    }
    final t = _v(kpi, 'target');
    return _isNum(t) ? t as num : null;
  }

  /// §9.11 Actual against target with a tolerance in percent: atteint, proche, ecart, inconnu.
  static Map<String, dynamic> compare(Object? direction, Object? tol, Object? target, Object? actual) {
    if (!_isNum(target) || !_isNum(actual)) return {'status': 'inconnu', 'delta': null};
    final tg = target as num, ac = actual as num;
    final m = (tg.abs() * (tol == null ? 0 : _num(tol))) / 100;
    final delta = ac - tg;
    if (direction == 'max') return {'status': ac <= tg ? 'atteint' : (ac <= tg + m ? 'proche' : 'ecart'), 'delta': delta};
    return {'status': ac >= tg ? 'atteint' : (ac >= tg - m ? 'proche' : 'ecart'), 'delta': delta};
  }

  /// §9.11 Before / now: amelioration, stable, degradation (margin = |before| x tol / 100).
  static Map<String, dynamic> evolution(Object? direction, Object? tol, Object? before, Object? now) {
    if (!_isNum(before) || !_isNum(now)) return {'status': 'inconnu', 'delta': null};
    final b = before as num, n = now as num;
    final m = (b.abs() * (tol == null ? 0 : _num(tol))) / 100;
    final delta = n - b;
    final better = direction == 'max' ? n < b - m : n > b + m;
    final worse = direction == 'max' ? n > b + m : n < b - m;
    return {'status': better ? 'amelioration' : (worse ? 'degradation' : 'stable'), 'delta': delta};
  }

  /// §9.11 One gap per indicator of the parcours; `provisional` while the lot is not closed.
  static Map<String, dynamic> kpiGaps(Object? doc, Object? day, Object? actuals, Object? closed) {
    if (!_valid(doc)) return _fail('invalid_parcours');
    final gaps = <Map<String, dynamic>>[];
    for (final k in (((doc as Map)['kpis'] as List?) ?? const []).cast<Map>()) {
      final target = targetOn(k, day);
      final av = _v(actuals, k['code'] as String);
      final actual = _isNum(av) ? av : null;
      gaps.add({
        'code': k['code'],
        'kpi': k['kpi'],
        'target': target,
        'actual': actual,
        ...compare(k['direction'], _v(k, 'tolerance_pct'), target, actual),
        'provisional': k['provisional'] == true && closed != true,
      });
    }
    return {'ok': true, 'gaps': gaps};
  }

  /// §9.11 Alerts crossed on a day: alerts without phases or of the current phase (null outside the parcours).
  static Map<String, dynamic> alertsOn(Object? doc, Object? phase, Object? values, Object? day) {
    if (!_valid(doc)) return _fail('invalid_parcours');
    Object? thr(Map a) => _truthy(a['threshold_curve']) ? targetOn({'curve': a['threshold_curve']}, day) : a['threshold'];
    bool op(Object? o, num x, Object? y) {
      if (!_isNum(y)) return false;
      final t = y as num;
      return switch (o) { '>' => x > t, '>=' => x >= t, '<' => x < t, '<=' => x <= t, _ => false };
    }

    final out = <Map<String, dynamic>>[];
    for (final a in (((doc as Map)['alerts'] as List?) ?? const []).cast<Map>()) {
      final ph = a['phases'];
      if (_truthy(ph) && !(phase != null && _listHas(ph, phase))) continue;
      final v = _v(values, a['kpi'] as String);
      if (!_isNum(v) || !op(a['op'], v as num, thr(a))) continue;
      out.add({
        'code': a['code'],
        'kpi': a['kpi'],
        'value': v,
        'threshold': thr(a),
        'severity': a['severity'],
        if (_truthy(a['propose'])) 'propose': a['propose'],
        if (_truthy(a['blocks'])) 'blocks': a['blocks'],
      });
    }
    return {'ok': true, 'alerts': out};
  }

  /// §9.12 First date after [start] where the daily temperatures (tenths of a degree) reach [requiredDd].
  static Map<String, dynamic> degreeDaysEnd(Object? start, Object? requiredDd, Object? temps, Object? referenceC) {
    final s = parcoursDay(start);
    if (s == null) return _fail('invalid_date');
    if (!_dec(requiredDd, 1) || (requiredDd as num) <= 0) return _fail('invalid_required');
    if (!_dec(referenceC, 1) || (referenceC as num) <= 0) return _fail('invalid_reference');
    final need = _jsRound(requiredDd * 10);
    final ref = _jsRound(referenceC * 10);
    var sum = 0, estimated = 0;
    for (var day = s + 1; day <= s + 3650; day++) {
      final v = temps is Map ? temps[parcoursDate(day)] : null;
      final int? t = _dec(v, 1) && (v as num) > 0 && v < 50 ? _jsRound(v * 10) : null;
      if (t == null) estimated++;
      sum += t ?? ref;
      if (sum >= need) return {'ok': true, 'end_date': parcoursDate(day), 'days': day - s, 'estimated_days': estimated};
    }
    return _fail('too_long');
  }

  /// §9.13 Target anchor: day 0 = target date - `anchor.target_day`.
  static Map<String, dynamic> startFromTarget(Object? doc, Object? target) {
    if (!_valid(doc)) return _fail('invalid_parcours');
    final an = (doc as Map)['anchor'];
    if (an is! Map || an['type'] != 'cible') return _fail('not_anchored');
    final t = parcoursDay(target);
    if (t == null) return _fail('invalid_date');
    return {'ok': true, 'start_date': parcoursDate(t - _int(an['target_day'])), 'start_day': 0};
  }

  /// §9.13 End of the withdrawal period: act + max(product notice, parcours floor); neither: null (RG-VEN-02).
  static Map<String, dynamic> withdrawalUntil(Object? act, Object? productDays, Object? floorDays) {
    final d = parcoursDay(act);
    if (d == null) return _fail('invalid_date');
    bool ok(Object? v) => v == null || (_isInt(v) && (v as num) >= 0 && v <= 3650);
    if (!ok(productDays) || !ok(floorDays)) return _fail('invalid_days');
    final ds = [productDays, floorDays].where(_isInt).map(_int).toList();
    return {'ok': true, 'until': ds.isEmpty ? null : parcoursDate(d + ds.reduce(_max))};
  }
}

int _max(int a, int b) => a > b ? a : b;
