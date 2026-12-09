import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/api/password_auth_client.dart';
import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import '../access/access_strings.dart';
import '../access/account_profile.dart';
import '../access/account_security.dart';
import '../onboarding/consent_strings.dart';
import '../onboarding/consents_screen.dart';
import '../usage_events.dart';

/// E65 — my data & consents: toggle consents, export request, account deletion (password for an account that has
/// one, D-13 / BE-MDP-08a ; otherwise the SMS code).
class MyDataScreen extends ConsumerStatefulWidget {
  const MyDataScreen({super.key});

  @override
  ConsumerState<MyDataScreen> createState() => _MyDataScreenState();
}

class _MyDataScreenState extends ConsumerState<MyDataScreen> {
  Map<String, bool>? _consents;
  Set<String> _pending = const {};
  bool _synced = true;
  /// Switches are locked while the server state is being read (no toggle racing the GET).
  bool _refreshing = true;
  String? _exportStatus;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final db = ref.read(localDbProvider);
    final local = await ConsentStore(db).load();
    final pending = await ConsentStore(db).pendingKeys();
    if (mounted) {
      setState(() {
        _consents = local;
        _pending = pending;
      });
    }
    // New phone or other device: the server holds the real choices (never show them all off).
    final store = ConsentStore(db);
    try {
      if (await store.refreshFromServer(ref.read(apiClientProvider)) && mounted) {
        final fresh = await store.load();
        if (mounted) setState(() => _consents = fresh);
      }
    } catch (e, st) {
      debugPrint('MyDataScreen consents refresh: $e\n$st');
    }
    final synced = await store.isSynced();
    if (mounted) {
      setState(() {
        _synced = synced;
        _refreshing = false;
      });
    }
    final req = await db.getKvJson('export_request');
    if (mounted && req != null) setState(() => _exportStatus = req['status']?.toString());
  }

  Future<void> _toggle(String scope, bool value) async {
    // `scope` is a consent key (scope, or scope@organisation): a withdrawal is queued and synced at once.
    if (scope == 'cgu_confidentialite' && !value) {
      showSnack(context, context.tr('cgu_required'));
      return;
    }
    final next = {...?_consents, scope: value};
    final db = ref.read(localDbProvider);
    final sync = ref.read(syncEngineProvider);
    setState(() => _consents = next);
    await ConsentStore(db).record(next);
    final pending = await ConsentStore(db).pendingKeys();
    if (mounted) setState(() => _pending = pending);
    await sync.sync();
    // Sent (or still waiting offline): the mention follows what the queue really holds.
    final left = await ConsentStore(db).pendingKeys();
    if (mounted) setState(() => _pending = left);
  }

  Future<void> _export() async {
    setState(() => _busy = true);
    final api = ref.read(apiClientProvider);
    final db = ref.read(localDbProvider);
    final messenger = ScaffoldMessenger.of(context);
    final offlineMsg = context.tr('needs_network');
    try {
      final r = await api.post('/me/export');
      await db.setKvJson('export_request', r);
      if (mounted) setState(() => _exportStatus = r['status']?.toString() ?? 'recue');
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.isNetwork ? offlineMsg : e.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    // MOB-MDP-01: an account with a password confirms with it (no SMS sent); otherwise the code as before.
    final profile = await ref.read(accountProfileProvider.future);
    if (!mounted) return;
    if (profile?.hasPassword == true) return _deleteWithPassword();
    if (profile?.hasPassword != false) {
      // Unknown (offline, error, field missing): never the code path on a guess (revue M-1), no call at all.
      showSnack(context,
          ref.read(connectivityProvider).online ? context.trM('delete_profile_unknown') : context.tr('needs_network'));
      return;
    }
    final session = ref.read(sessionProvider);
    final api = ref.read(apiClientProvider);
    final messenger = ScaffoldMessenger.of(context);
    final offlineMsg = context.tr('needs_network');
    final code = TextEditingController();
    try {
      await api.post('/auth/otp/request', {'phone': session.phone}, true);
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.isNetwork ? offlineMsg : e.message)));
      return;
    }
    if (!mounted) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(c.tr('delete_account')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(c.tr('delete_account_warning')),
            const SizedBox(height: 12),
            TextField(
              controller: code,
              keyboardType: TextInputType.number,
              maxLength: 6,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(labelText: c.tr('otp_code')),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: Text(c.tr('cancel'))),
          TextButton(
            onPressed: () => Navigator.pop(c, true),
            child: Text(c.tr('delete'), style: const TextStyle(color: RfColors.coral)),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      final r = await api.delete('/me', {'otp_code': code.text.trim()});
      messenger.showSnackBar(SnackBar(
        content: Text(r['scheduled_for'] == null ? 'OK' : '${r['scheduled_for']}'),
      ));
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.isNetwork ? offlineMsg : e.message)));
    }
  }

  Future<void> _deleteWithPassword() async {
    final messenger = ScaffoldMessenger.of(context);
    final lang = context.lang;
    final done = context.trM('delete_scheduled');
    String doneOn(String d) => context.trM('delete_scheduled_on', {'date': Fmt.date(d, lang)});
    final data = await showDialog<Map<String, dynamic>>(
        context: context, builder: (_) => const _DeleteWithPasswordDialog());
    if (data == null) return;
    final on = data['scheduled_for'];
    messenger.showSnackBar(SnackBar(content: Text(on is String ? doneOn(on) : done)));
  }

  @override
  Widget build(BuildContext context) {
    final consents = _consents;
    final authed = ref.watch(sessionProvider.select((s) => s.isAuthenticated));
    ref.watch(accountProfileProvider); // read on opening (cached), ready when « Supprimer mon compte » is tapped
    return TrackedScreen('E65', Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            ScreenHeader(title: context.tr('my_data'), subtitle: context.tr('my_data_subtitle')),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 8, RfSpace.gutter, 24),
                children: [
                  SectionLabel(context.tr('consents')),
                  if (consents == null) const SkeletonList(rows: 3),
                  if (consents != null && !_synced)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Text(context.tr('consents_unsynced'),
                          style: RfType.body(size: 12, color: RfColors.textMuted)),
                    ),
                  if (consents != null)
                    for (final item in consentItems(ref.watch(sessionProvider.select((s) => s.memberships)), stored: consents, pending: _pending))
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        value: consents[item.key] ?? false,
                        onChanged: _refreshing ? null : (v) => _toggle(item.key, v),
                        title: Text(consentTitle(context, item), style: RfType.body(size: 14, color: RfColors.text)),
                        subtitle: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(consentDescription(context, item),
                                style: RfType.body(size: 12, color: RfColors.textMuted)),
                            if (_pending.contains(item.key))
                              Text(context.trCo('consent_pending'), style: RfType.body(size: 12, color: RfColors.amber)),
                          ],
                        ),
                      ),
                  const SizedBox(height: RfSpace.gap),
                  SectionLabel(context.tr('export_my_data')),
                  const SizedBox(height: 8),
                  Text(
                    _exportStatus == null ? context.tr('export_desc') : context.tr('export_status_$_exportStatus'),
                    style: RfType.body(size: 13, color: RfColors.textSoft),
                  ),
                  const SizedBox(height: 8),
                  PillButton(
                    label: context.tr('request_export'),
                    kind: PillKind.outline,
                    busy: _busy,
                    onPressed: authed ? _export : null,
                  ),
                  const SizedBox(height: RfSpace.gap * 2),
                  SectionLabel(context.tr('delete_account'), color: RfColors.coral),
                  const SizedBox(height: 8),
                  Text(
                      ref.watch(accountProfileProvider).valueOrNull?.hasPassword == true
                          ? context.trM('delete_desc_password')
                          : context.tr('delete_account_desc'),
                      style: RfType.body(size: 13, color: RfColors.textSoft)),
                  const SizedBox(height: 8),
                  PillButton(
                    label: context.tr('delete_account'),
                    kind: PillKind.outlineCoral,
                    onPressed: authed ? _delete : null,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    ));
  }
}

/// Deletion confirmed with the password (`DELETE /v1/me { password }`, socle `PasswordAuthClient.deleteAccount`).
class _DeleteWithPasswordDialog extends ConsumerStatefulWidget {
  const _DeleteWithPasswordDialog();

  @override
  ConsumerState<_DeleteWithPasswordDialog> createState() => _DeleteWithPasswordDialogState();
}

class _DeleteWithPasswordDialogState extends ConsumerState<_DeleteWithPasswordDialog> {
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy || _password.text.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final r = await ref.read(passwordAuthClientProvider).deleteAccount(password: _password.text);
    if (!mounted) return;
    if (r is AuthOk) {
      Navigator.pop(context, r.data);
      return;
    }
    setState(() {
      _busy = false;
      _password.clear();
      _error = r is AuthCurrentPasswordWrong ? context.trM('delete_password_wrong') : authResultText(context, r);
    });
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr('delete_account')),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(context.trM('delete_password_warning')),
            const SizedBox(height: 8),
            Text(context.trM('delete_with_password'), style: RfType.body(size: 13, color: RfColors.textSoft)),
            const SizedBox(height: 10),
            PasswordField(controller: _password, label: context.trM('pwd_password'), autofill: AutofillHints.password),
            if (_error != null) ...[
              const SizedBox(height: 10),
              Semantics(liveRegion: true, child: Text(_error!, style: RfType.body(size: 13, color: RfColors.coral))),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: _busy ? null : () => Navigator.pop(context),
          child: Text(context.tr('cancel')),
        ),
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch)),
          onPressed: _busy ? null : _submit,
          child: Text(context.tr('delete'), style: const TextStyle(color: RfColors.coral)),
        ),
      ],
    );
  }
}
