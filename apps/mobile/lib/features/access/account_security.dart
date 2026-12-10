import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/password_auth_client.dart';
import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';
import 'access_strings.dart';
import 'account_profile.dart';

/// Password sign-in screens of D-13 (MOB-MDP-01, auth-mot-de-passe 0.2.0): « Creer mon mot de passe » after a code
/// sign-in, « Ajouter mon adresse » (e-mail optional, E02), « Mot de passe oublie » (web page), and the texts of every
/// result of the socle's [PasswordAuthClient]. No credential is ever kept by a screen after the call.

/// « Ajouter mon adresse » is offered only when the server route `POST /v1/me/email` exists (BE-MDP-08, phase 3:
/// not delivered yet, answers 404). Turn on (or override in a test) when BE-MDP-08 ships.
final emailAddAvailableProvider = Provider<bool>((_) => false);

/// `x-password-policy.min_length` of the contract (repeated to help; the server decides).
const int kPasswordMinLength = 8;

/// Text of an [AuthResult] that is not a success. Sign-in: every 401 is ONE text (no oracle).
String authResultText(BuildContext context, AuthResult r) => switch (r) {
      AuthOk() => '',
      AuthInvalidCredentials() => context.trM('pwd_login_invalid'),
      AuthUnconfirmed() => context.trM('pwd_login_unconfirmed'),
      AuthInactive() => context.trM('pwd_login_inactive'),
      AuthCurrentPasswordWrong() => context.trM('pwd_current_wrong'),
      AuthReauthRequired() => context.trM('pwd_reauth_required'),
      AuthNoPassword() => context.trM('pwd_no_password'),
      AuthPasswordPolicy(:final reason) => switch (reason) {
          'too_short' => context.trM('pwd_policy_too_short', {'n': kPasswordMinLength}),
          'too_long' => context.trM('pwd_policy_too_long'),
          'too_common' => context.trM('pwd_policy_too_common'),
          'contains_identifier' => context.trM('pwd_policy_identifier'),
          _ => context.trM('pwd_policy_rule', {'n': kPasswordMinLength}),
        },
      AuthInvalidInput() => context.trM('pwd_invalid_input'),
      AuthRateLimited(:final retryAfter) =>
        context.trM('pwd_rate_limited', {'n': ((retryAfter?.inSeconds ?? 60) / 60).ceil().clamp(1, 60)}),
      AuthNeedsNetwork() => context.trM('pwd_needs_network'),
      AuthFailed() => context.trM('trial_failed'),
    };

/// Opens « Mot de passe oublie » on the web site (no route on the phone, D-13); when the page cannot be opened, a
/// short message instead of nothing (fidelity 6).
Future<void> openForgotPassword(BuildContext context, WidgetRef ref, {Future<bool> Function(Uri)? launcher}) async {
  final uri = ref.read(passwordAuthClientProvider).forgotPasswordUri;
  final messenger = ScaffoldMessenger.maybeOf(context);
  final failed = context.trM('pwd_needs_network');
  var opened = false;
  try {
    opened = await (launcher ?? (u) => launchUrl(u, mode: LaunchMode.externalApplication))(uri);
  } on Exception catch (e) {
    debugPrint('openForgotPassword: $e');
  }
  if (!opened) messenger?.showSnackBar(SnackBar(content: Text(failed)));
}

/// Opener of the « Mot de passe oublie » page; replaced in tests.
final forgotPasswordLauncherProvider = Provider<Future<bool> Function(Uri)>(
    (ref) => (u) => launchUrl(u, mode: LaunchMode.externalApplication));

/// Password field with a show / hide button (48 dp).
class PasswordField extends StatefulWidget {
  const PasswordField({super.key, required this.controller, required this.label, this.helper, this.autofill});
  final TextEditingController controller;
  final String label;
  final String? helper;
  final String? autofill;

  @override
  State<PasswordField> createState() => _PasswordFieldState();
}

class _PasswordFieldState extends State<PasswordField> {
  bool _visible = false;

  @override
  Widget build(BuildContext context) {
    return TextField(
      controller: widget.controller,
      obscureText: !_visible,
      enableSuggestions: false,
      autocorrect: false,
      autofillHints: widget.autofill == null ? null : [widget.autofill!],
      decoration: InputDecoration(
        labelText: widget.label,
        helperText: widget.helper,
        helperMaxLines: 3,
        suffixIcon: IconButton(
          tooltip: context.trM(_visible ? 'pwd_hide' : 'pwd_show'),
          icon: Icon(_visible ? Icons.visibility_off_outlined : Icons.visibility_outlined, color: RfColors.textMuted),
          onPressed: () => setState(() => _visible = !_visible),
        ),
      ),
    );
  }
}

/// « Connexion » section of Settings: create or change the password, add or change the e-mail address, forgotten
/// password. Reads the account fields online ([accountProfileProvider]); offline: a short line, no action.
class AccountSecurityPanel extends ConsumerWidget {
  const AccountSecurityPanel({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!ref.watch(sessionProvider.select((s) => s.isAuthenticated))) return const SizedBox.shrink();
    final online = ref.watch(connectivityProvider.select((c) => c.online));
    final profile = ref.watch(accountProfileProvider);
    final p = profile.valueOrNull;
    final emailAdd = ref.watch(emailAddAvailableProvider);
    // `GET /me` gives `email_verified` (not the address itself): « confirmed » is told from that flag alone.
    final String? emailLine = p == null
        ? null
        : (p.email != null
            ? (p.emailVerified == true
                ? context.trM('email_current', {'email': p.email})
                : context.trM('email_unverified', {'email': p.email}))
            : (p.emailVerified == true
                ? context.trM('email_confirmed')
                : (emailAdd ? context.trM('email_add_hint') : null)));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SectionLabel(context.trM('pwd_section')),
        const SizedBox(height: 8),
        if (!online || (p == null && !profile.isLoading))
          Text(context.trM('pwd_needs_network_manage'), style: RfType.body(size: 13, color: RfColors.textMuted))
        else if (p == null)
          const SkeletonList(rows: 1)
        else ...[
          Text(
            p.hasPassword == true ? context.trM('pwd_has_password') : context.trM('pwd_create_hint'),
            style: RfType.body(size: 13, color: RfColors.textSoft),
          ),
          const SizedBox(height: 8),
          PillButton(
            label: context.trM(p.hasPassword == true ? 'pwd_change_cta' : 'pwd_create_cta'),
            kind: p.hasPassword == true ? PillKind.outline : PillKind.lime,
            expand: true,
            onPressed: () => _passwordDialog(context, ref, hasPassword: p.hasPassword == true),
          ),
          if (p.hasPassword == true)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
                onPressed: () =>
                    openForgotPassword(context, ref, launcher: ref.read(forgotPasswordLauncherProvider)),
                child: Text(context.trM('pwd_forgot')),
              ),
            ),
          const SizedBox(height: 12),
          if (emailLine != null) ...[
            Text(emailLine, style: RfType.body(size: 13, color: RfColors.textSoft)),
            const SizedBox(height: 8),
          ],
          if (emailAdd)
            PillButton(
              label: context.trM(p.email == null ? 'email_add_cta' : 'email_change_cta'),
              kind: PillKind.outline,
              expand: true,
              onPressed: () => _emailDialog(context, ref, hasPassword: p.hasPassword == true, change: p.email != null),
            ),
        ],
      ],
    );
  }

  Future<void> _passwordDialog(BuildContext context, WidgetRef ref, {required bool hasPassword}) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => _PasswordDialog(hasPassword: hasPassword),
    );
    if (ok == true && context.mounted) {
      showSnack(context, context.trM('pwd_saved'));
      ref.invalidate(accountProfileProvider);
    }
  }

  Future<void> _emailDialog(BuildContext context, WidgetRef ref, {required bool hasPassword, bool change = false}) async {
    final ok = await showDialog<bool>(
        context: context, builder: (_) => _EmailDialog(hasPassword: hasPassword, change: change));
    if (ok == true && context.mounted) {
      showSnack(context, context.trM('email_link_sent'));
      ref.invalidate(accountProfileProvider);
    }
  }
}

class _PasswordDialog extends ConsumerStatefulWidget {
  const _PasswordDialog({required this.hasPassword});
  final bool hasPassword;

  @override
  ConsumerState<_PasswordDialog> createState() => _PasswordDialogState();
}

class _PasswordDialogState extends ConsumerState<_PasswordDialog> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _again = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _again.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    if (_next.text.characters.length < kPasswordMinLength) {
      setState(() => _error = context.trM('pwd_policy_too_short', {'n': kPasswordMinLength}));
      return;
    }
    if (_next.text != _again.text) {
      setState(() => _error = context.trM('pwd_mismatch'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final r = await ref.read(passwordAuthClientProvider).createPassword(
          newPassword: _next.text,
          currentPassword: widget.hasPassword ? _current.text : null,
        );
    if (!mounted) return;
    if (r is AuthOk) {
      Navigator.pop(context, true);
      return;
    }
    setState(() {
      _busy = false;
      _error = authResultText(context, r);
    });
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.trM(widget.hasPassword ? 'pwd_change_cta' : 'pwd_create_cta')),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (widget.hasPassword) ...[
              PasswordField(controller: _current, label: context.trM('pwd_current'), autofill: AutofillHints.password),
              const SizedBox(height: 10),
            ],
            PasswordField(
              controller: _next,
              label: context.trM('pwd_new'),
              helper: context.trM('pwd_policy_rule', {'n': kPasswordMinLength}),
              autofill: AutofillHints.newPassword,
            ),
            const SizedBox(height: 10),
            PasswordField(controller: _again, label: context.trM('pwd_again'), autofill: AutofillHints.newPassword),
            if (_error != null) ...[
              const SizedBox(height: 10),
              Semantics(liveRegion: true, child: Text(_error!, style: RfType.body(size: 13, color: RfColors.errorText))),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: _busy ? null : () => Navigator.pop(context, false),
          child: Text(context.tr('cancel')),
        ),
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: _busy ? null : _submit,
          child: Text(context.tr('save')),
        ),
      ],
    );
  }
}

class _EmailDialog extends ConsumerStatefulWidget {
  const _EmailDialog({required this.hasPassword, this.change = false});
  final bool hasPassword;
  final bool change;

  @override
  ConsumerState<_EmailDialog> createState() => _EmailDialogState();
}

class _EmailDialogState extends ConsumerState<_EmailDialog> {
  final _email = TextEditingController();
  final _current = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _current.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final email = _email.text.trim();
    if (!RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(email)) {
      setState(() => _error = context.trM('email_invalid'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final r = await ref.read(passwordAuthClientProvider).addEmail(
          email: email,
          currentPassword: widget.hasPassword ? _current.text : null,
        );
    if (!mounted) return;
    if (r is AuthOk) {
      Navigator.pop(context, true);
      return;
    }
    // 404/405: the route is not delivered yet (BE-MDP-08): a final answer, never « retry ».
    final notThere = r is AuthFailed && (r.error.status == 404 || r.error.status == 405);
    setState(() {
      _busy = false;
      _error = notThere
          ? context.trM('email_not_available')
          : r is AuthInvalidInput ? context.trM('email_invalid') : authResultText(context, r);
    });
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.trM(widget.change ? 'email_change_cta' : 'email_add_cta')),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(context.trM('email_why'), style: RfType.body(size: 13, color: RfColors.textSoft)),
            const SizedBox(height: 10),
            TextField(
              controller: _email,
              keyboardType: TextInputType.emailAddress,
              autocorrect: false,
              autofillHints: const [AutofillHints.email],
              decoration: InputDecoration(labelText: context.trM('email_label')),
            ),
            if (widget.hasPassword) ...[
              const SizedBox(height: 10),
              PasswordField(controller: _current, label: context.trM('pwd_current'), autofill: AutofillHints.password),
            ],
            if (_error != null) ...[
              const SizedBox(height: 10),
              Semantics(liveRegion: true, child: Text(_error!, style: RfType.body(size: 13, color: RfColors.errorText))),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: _busy ? null : () => Navigator.pop(context, false),
          child: Text(context.tr('cancel')),
        ),
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: _busy ? null : _submit,
          child: Text(context.trM('email_send_link')),
        ),
      ],
    );
  }
}
