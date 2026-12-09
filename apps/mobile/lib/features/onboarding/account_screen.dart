import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/analytics/analytics_catalogue.dart';
import '../../core/api/password_auth_client.dart';
import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/params/country_phone.dart';
import '../../core/params/resolution.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';
import '../access/access_strings.dart';
import '../access/account_security.dart';
import 'consents_screen.dart' show ConsentStore;
import 'onboarding_scaffold.dart';
import '../usage_events.dart';

/// Country packs installed on the device (bundled, then pulled from the server).
final _packsProvider = FutureProvider<List<ParamPack>>((ref) => ref.read(paramsRepositoryProvider).allPacks());

/// E02 — account creation: phone + OTP; offline → provisional local account. Sign-in with an identifier (number or
/// address) and a password (D-13, MOB-MDP-01): one text for any wrong credential, « Mot de passe oublie » opens the
/// web page.
class AccountScreen extends ConsumerStatefulWidget {
  const AccountScreen({super.key});

  @override
  ConsumerState<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends ConsumerState<AccountScreen> {
  final _phone = TextEditingController();
  final _code = TextEditingController();
  final _name = TextEditingController();
  final _identifier = TextEditingController();
  final _password = TextEditingController();

  /// Sign-in with a password (D-13) instead of a code.
  bool _passwordMode = false;

  /// Country chosen by the user; never a coded default (see [_selected]).
  String? _country;
  List<CountryPhone> _phones = const [];
  bool _codeSent = false;
  bool _busy = false;
  String? _error;
  String? _devCode;
  int _retryAfter = 0;
  Timer? _timer;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    _name.dispose();
    _identifier.dispose();
    _password.dispose();
    _timer?.cancel();
    super.dispose();
  }

  /// The chosen country, or the only installed one (preselected because it is the only one).
  CountryPhone? get _selected {
    for (final p in _phones) {
      if (p.country == _country) return p;
    }
    return _phones.length == 1 ? _phones.single : null;
  }

  bool get _international {
    final t = _phone.text.trim();
    return t.startsWith('+') || t.startsWith('00');
  }

  /// E.164 number from the pack rules of the chosen country (same rule as the API), or null.
  String? get _e164 => toE164(_phone.text, _selected);

  /// Validation message for the typed number, or null when it is usable.
  String? _phoneError() {
    if (_e164 != null) return null;
    if (!_international && _selected == null && _phones.isNotEmpty) return context.tr('err_country');
    return context.tr('err_phone');
  }

  void _startCountdown(int seconds) {
    _timer?.cancel();
    setState(() => _retryAfter = seconds);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted || _retryAfter <= 0) {
        t.cancel();
        return;
      }
      setState(() => _retryAfter--);
    });
  }

  Future<void> _requestCode() async {
    final invalid = _phoneError();
    if (invalid != null) {
      setState(() => _error = invalid);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final r = await ref.read(apiClientProvider).post('/auth/otp/request', {'phone': _e164!}, true);
      if (!mounted) return;
      setState(() {
        _codeSent = true;
        _devCode = kDebugMode ? r['dev_code']?.toString() : null;
      });
      _startCountdown((r['retry_after_s'] as num?)?.toInt() ?? 60);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.isNetwork ? context.tr('otp_offline') : e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verify() async {
    final code = _code.text.trim();
    if (!RegExp(r'^[0-9]{6}$').hasMatch(code)) {
      setState(() => _error = context.tr('err_otp'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    // Capture everything up-front: once the session changes, the router leaves
    // this screen and `ref` must not be used any more.
    final session = ref.read(sessionProvider);
    final api = ref.read(apiClientProvider);
    final tokens = ref.read(tokenStoreProvider);
    final ent = ref.read(entitlementsProvider);
    final sync = ref.read(syncEngineProvider);
    final db = ref.read(localDbProvider);
    final params = ref.read(paramsRepositoryProvider);
    final analytics = ref.read(analyticsProvider);
    final typedName = _name.text.trim();
    final phone = _e164!;
    try {
      final r = await api.post(
        '/auth/otp/verify',
        {
          'phone': phone,
          'code': code,
          if (session.provisional && session.userId != null) 'provisional_user_id': session.userId,
        },
        true,
      );
      await tokens.save(
        access: r['access_token'].toString(),
        refresh: r['refresh_token']?.toString(),
      );
      final user = ApiClient.asMap(r['user']);
      // Cache the platform public key (packs + entitlements verification) and /me.
      Map<String, dynamic>? me;
      try {
        // The kid is kept: a token signed by another key triggers a key refresh (B1, n1).
        final info = await params.fetchPublicKeyInfo();
        if (info != null) await ent.setPublicKey(info.key, kid: info.kid);
        me = await api.get('/me');
        if (me['entitlements'] is Map) {
          await ent.update(Map<String, dynamic>.from(me['entitlements'] as Map));
        }
        if (typedName.isNotEmpty && me['name'] == null) {
          await api.patch('/me', {'name': typedName});
        }
      } on ApiException catch (_) {
        // non-blocking: retried by the sync engine
      }
      await session.signedIn(
        userId: (user['id'] ?? session.userId ?? '').toString(),
        phone: phone,
        name: typedName.isEmpty ? user['name'] as String? : typedName,
        language: user['language'] as String?,
      );
      if (me != null) await session.applyMe(me);
      // ME-05 (EF-ANA-01): `login` {method: otp}; the service stays OFF until the farmer opts in. Never blocks the login.
      unawaited(() async {
        try {
          await analytics.track(AnalyticsEvent.login, {'method': 'otp'});
        } catch (e, st) {
          debugPrint('AccountScreen login event: $e\n$st');
        }
      }());
      // Consents already given elsewhere (E03 may be skipped): read them before any toggle.
      unawaited(() async {
        try {
          await ConsentStore(db).refreshFromServer(api);
        } catch (e, st) {
          debugPrint('AccountScreen consents refresh: $e\n$st'); // non-blocking, E65 retries
        }
      }());
      unawaited(sync.sync(manual: true));
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.isNetwork ? context.tr('otp_offline') : e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Identifier as the server wants it: an address as typed, a number in E.164 (national numbers with the chosen
  /// country's rule, the same as the code sign-in).
  String get _identifierValue {
    final t = _identifier.text.trim();
    if (t.contains('@')) return t;
    return toE164(t, _selected) ?? t;
  }

  Future<void> _login() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    // The socle signs the session in on success: the router then leaves this screen (nothing else to do here).
    final r = await ref.read(passwordAuthClientProvider).login(identifier: _identifierValue, password: _password.text);
    if (r is AuthOk) {
      // Consents given on the web (site account): read them before E03 shows its toggles (EF-CON-01).
      final api = ref.read(apiClientProvider);
      final db = ref.read(localDbProvider);
      unawaited(() async {
        try {
          await ConsentStore(db).refreshFromServer(api);
        } catch (e, st) {
          debugPrint('AccountScreen consents refresh (password): $e\n$st'); // non-blocking, E65 retries
        }
      }());
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (r is! AuthOk) {
        _error = authResultText(context, r);
        _password.clear(); // never kept after a failed attempt
      }
    });
  }

  Widget _modeSwitch(BuildContext context) => Semantics(
        container: true,
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            RfChip(
              label: context.trM('pwd_mode_code'),
              selected: !_passwordMode,
              onTap: _busy
                  ? () {}
                  : () => setState(() {
                _passwordMode = false;
                _error = null;
              }),
            ),
            RfChip(
              label: context.trM('pwd_mode_password'),
              selected: _passwordMode,
              onTap: _busy
                  ? () {}
                  : () => setState(() {
                _passwordMode = true;
                _error = null;
              }),
            ),
          ],
        ),
      );

  Widget _passwordBody(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            controller: _identifier,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            autofillHints: const [AutofillHints.username],
            decoration: InputDecoration(
              labelText: context.trM('pwd_identifier'),
              helperText: context.trM('pwd_identifier_help'),
              helperMaxLines: 2,
            ),
          ),
          const SizedBox(height: 14),
          PasswordField(controller: _password, label: context.trM('pwd_password'), autofill: AutofillHints.password),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
              onPressed: () => openForgotPassword(context, ref, launcher: ref.read(forgotPasswordLauncherProvider)),
              child: Text(context.trM('pwd_forgot')),
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 6),
            Semantics(liveRegion: true, child: Text(_error!, style: RfType.body(size: 13, color: RfColors.coral))),
          ],
        ],
      );

  Future<void> _offline() async {
    final invalid = _phoneError();
    if (invalid != null) {
      setState(() => _error = invalid);
      return;
    }
    await ref.read(sessionProvider).createProvisional(
          phone: _e164!,
          name: _name.text.trim().isEmpty ? null : _name.text.trim(),
        );
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(sessionProvider);
    _phones = countryPhones(ref.watch(_packsProvider).valueOrNull ?? const <ParamPack>[]);
    final selected = _selected;
    return TrackedScreen('E02', OnboardingScaffold(
      step: 2,
      title: _passwordMode ? context.trM('pwd_title') : context.tr('onb_account_title'),
      subtitle: _passwordMode ? context.trM('pwd_subtitle') : context.tr('onb_account_subtitle'),
      onBack: () => session.setSpeculations(const []),
      body: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _modeSwitch(context),
            const SizedBox(height: 14),
            if (_passwordMode)
              _passwordBody(context)
            else ...[
              TextField(
                controller: _name,
                textCapitalization: TextCapitalization.words,
                autofillHints: const [AutofillHints.name],
                decoration: InputDecoration(labelText: context.tr('your_name_optional')),
              ),
              const SizedBox(height: 14),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SizedBox(
                    width: 112,
                    child: DropdownButtonFormField<String>(
                      key: ValueKey('dial:${_phones.length}:${selected?.country}'),
                      initialValue: selected?.country,
                      isExpanded: true,
                      dropdownColor: RfColors.panel,
                      decoration: InputDecoration(labelText: context.tr('dial_code')),
                      items: [
                        for (final p in _phones)
                          DropdownMenuItem(
                            value: p.country,
                            child:
                                Text('${p.country} ${p.dialCode}', style: RfType.mono(size: 13, color: RfColors.text)),
                          ),
                      ],
                      onChanged: _codeSent || _phones.isEmpty ? null : (v) => setState(() => _country = v),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: TextField(
                      controller: _phone,
                      enabled: !_codeSent,
                      keyboardType: TextInputType.phone,
                      autofillHints: const [AutofillHints.telephoneNumberNational],
                      // `+` lets the user type an international number when no country pack fits.
                      inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9 +]'))],
                      style: RfType.mono(size: 18, color: RfColors.text),
                      decoration: InputDecoration(labelText: context.tr('phone'), hintText: selected?.nationalExample),
                    ),
                  ),
                ],
              ),
              if (_codeSent) ...[
                const SizedBox(height: 14),
                TextField(
                  controller: _code,
                  keyboardType: TextInputType.number,
                  autofillHints: const [AutofillHints.oneTimeCode],
                  maxLength: 6,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  textAlign: TextAlign.center,
                  style: RfType.mono(size: 24, color: RfColors.text, letterSpacing: 6),
                  decoration: InputDecoration(labelText: context.tr('otp_code'), counterText: ''),
                ),
                if (_devCode != null)
                  Text(context.tr('dev_code', {'code': _devCode}), style: RfType.mono(size: 12, color: RfColors.cyan)),
                const SizedBox(height: 6),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: _retryAfter > 0 || _busy ? null : _requestCode,
                    child: Text(
                        _retryAfter > 0 ? context.tr('otp_resend_in', {'s': _retryAfter}) : context.tr('otp_resend')),
                  ),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 10),
                Semantics(
                  liveRegion: true,
                  child: Text(_error!, style: RfType.body(size: 13, color: RfColors.coral)),
                ),
              ],
              const SizedBox(height: 16),
              Text(context.tr('onb_account_offline_hint'),
                  style: RfType.body(size: 12, color: RfColors.textMuted, height: 1.5)),
            ],
          ],
        ),
      ),
      actions: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PillButton(
            label: _passwordMode ? context.trM('pwd_login_cta') : context.tr(_codeSent ? 'verify' : 'send_code'),
            fontSize: 16,
            padding: const EdgeInsets.all(16),
            busy: _busy,
            onPressed: _passwordMode ? _login : (_codeSent ? _verify : _requestCode),
          ),
          if (!_passwordMode) ...[
            const SizedBox(height: 8),
            PillButton(
              label: context.tr('continue_offline'),
              kind: PillKind.outline,
              bold: false,
              onPressed: _busy ? null : _offline,
            ),
          ],
        ],
      ),
    ));
  }
}
