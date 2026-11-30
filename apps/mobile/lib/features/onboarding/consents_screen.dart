import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/data/providers.dart';
import '../../core/db/local_db.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/ids.dart';
import '../../core/widgets/common.dart';
import 'onboarding_scaffold.dart';

/// Consent scopes of dossier 03 `consent_scope` shown at onboarding (E03) and in E65.
const kConsentScopes = [
  'cgu_confidentialite',
  'partage_veterinaire',
  'partage_organisation',
  'surveillance_agregats',
  'messages_whatsapp',
  'messages_sms',
];
const kConsentTextVersion = 'cgu-2026-10';

/// Local copy of the latest consent per scope (kv `consents`) + queued POST /me/consents.
const _maxPages = 20;
const _pageLimit = 500;

class ConsentStore {
  ConsentStore(this.db);
  final LocalDb db;

  Future<Map<String, bool>> load() async {
    final j = await db.getKvJson('consents') ?? {};
    return {for (final s in kConsentScopes) s: j[s] == true};
  }

  /// kv flag: the local copy was read from the server at least once (E65 shows a notice otherwise).
  Future<bool> isSynced() async => await db.getKv('consents_synced') == '1';

  /// Adopts the server's latest consent per scope (GET /me/consents), so a new phone starts
  /// from what was granted elsewhere and a toggle only sends its own change. The latest is the
  /// greatest `granted_at` / `created_at` (the order of the list is not relied upon) and
  /// `next_cursor` is followed. Nothing is written if a consent was changed or is still queued
  /// (before or DURING the read: the local choice is newer than the server's answer).
  /// Returns false when the server could not be read (offline: the local copy stays).
  Future<bool> refreshFromServer(ApiClient api) async {
    if (await _hasQueuedConsents()) return false;
    final before = await db.getKv('consents');
    final latest = <String, (bool, DateTime?)>{};
    try {
      String? cursor;
      var done = false;
      for (var page = 0; page < _maxPages && !done; page++) {
        // Largest page of the API (500): _maxPages pages cover 10 000 consent lines (agent or USSD accounts).
        final body = await api.get('/me/consents', query: {'limit': _pageLimit, if (cursor != null) 'cursor': cursor});
        for (final r in ApiClient.asList(body)) {
          final scope = r['scope']?.toString();
          if (scope == null) continue;
          final at = DateTime.tryParse((r['granted_at'] ?? r['created_at'] ?? '').toString());
          final known = latest[scope];
          final newer = known == null || (at != null && (known.$2 == null || at.isAfter(known.$2!)));
          if (newer) latest[scope] = (r['granted'] == true, at);
        }
        final next = body['next_cursor']?.toString();
        if (next == null || next.isEmpty) {
          done = true;
        } else if (next == cursor) {
          debugPrint('ConsentStore: next_cursor does not advance ($next), refresh abandoned');
          return false;
        } else {
          cursor = next;
        }
      }
      if (!done) {
        debugPrint('ConsentStore: more than $_maxPages pages of consents, refresh abandoned');
        return false;
      }
    } on ApiException {
      return false;
    }
    if (await _hasQueuedConsents() || await db.getKv('consents') != before) return false;
    final current = await db.getKvJson('consents') ?? {};
    await db.setKvJson('consents', {...current, for (final e in latest.entries) e.key: e.value.$1});
    await db.setKv('consents_synced', '1');
    return true;
  }

  Future<bool> _hasQueuedConsents() async {
    for (final a in await db.pendingActions()) {
      if (a.payload['path'] == '/me/consents') return true;
    }
    return false;
  }

  /// One POST per real change. The POST and the local state are written in ONE transaction
  /// (`LocalDb.setKvAndQueueAction`): a kill leaves both or neither, so a retry never queues the
  /// same change twice. A queued change equal to the LAST queued one for the scope is not queued
  /// again (the state alone is written).
  Future<void> record(Map<String, bool> choices) async {
    final current = await db.getKvJson('consents') ?? {};
    for (final e in choices.entries) {
      // A scope never recorded counts as "not granted": an untouched box is not a change,
      // so it must not stack an implicit refusal (dossier 05 §2).
      if ((current[e.key] == true) == e.value) continue;
      bool? lastQueued;
      for (final a in await db.pendingActions()) {
        final body = a.payload['body'];
        if (a.payload['path'] == '/me/consents' && body is Map && body['scope'] == e.key) {
          lastQueued = body['granted'] == true;
        }
      }
      current[e.key] = e.value;
      if (lastQueued != e.value) {
        await db.setKvAndQueueAction('consents', jsonEncode(current), 'POST', '/me/consents', {
          'id': Ids.newId(),
          'scope': e.key,
          'granted': e.value,
          'text_version': kConsentTextVersion,
          'channel': 'app',
        });
      } else {
        await db.setKvJson('consents', current);
      }
    }
  }
}

/// E03 — consents: CGU mandatory, other boxes optional.
class ConsentsScreen extends ConsumerStatefulWidget {
  const ConsentsScreen({super.key});

  @override
  ConsumerState<ConsentsScreen> createState() => _ConsentsScreenState();
}

class _ConsentsScreenState extends ConsumerState<ConsentsScreen> {
  final Map<String, bool> _choices = {for (final s in kConsentScopes) s: false};
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _prefill();
  }

  /// Consents already known locally (read from the server at sign-in) are shown ticked.
  Future<void> _prefill() async {
    final known = await ConsentStore(ref.read(localDbProvider)).load();
    if (!mounted) return;
    setState(() {
      for (final e in known.entries) {
        if (e.value) _choices[e.key] = true;
      }
    });
  }

  Future<void> _continue() async {
    setState(() => _busy = true);
    try {
      final session = ref.read(sessionProvider);
      await ConsentStore(ref.read(localDbProvider)).record(_choices);
      await session.setConsentsDone();
    } catch (e, st) {
      // Local write failed: log the cause, tell the farmer and keep the button usable.
      debugPrint('ConsentsScreen: $e\n$st');
      if (mounted) showSnack(context, context.tr('error_generic'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cguOk = _choices['cgu_confidentialite'] == true;
    return OnboardingScaffold(
      step: 3,
      title: context.tr('onb_consents_title'),
      subtitle: context.tr('onb_consents_subtitle'),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Panel(
            child: Text(context.tr('privacy_summary'),
                style: RfType.body(size: 13, color: RfColors.textSoft, height: 1.5)),
          ),
          const SizedBox(height: 12),
          for (final scope in kConsentScopes)
            CheckboxListTile(
              value: _choices[scope],
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              onChanged: (v) => setState(() => _choices[scope] = v ?? false),
              title: Text(
                context.tr('consent_$scope') + (scope == 'cgu_confidentialite' ? ' *' : ''),
                style: RfType.body(size: 14, color: RfColors.text),
              ),
              subtitle: Text(context.tr('consent_${scope}_desc'),
                  style: RfType.body(size: 12, color: RfColors.textMuted)),
            ),
        ],
      ),
      actions: PillButton(
        label: context.tr('continue'),
        fontSize: 16,
        padding: const EdgeInsets.all(16),
        expand: true,
        busy: _busy,
        onPressed: cguOk ? _continue : null,
      ),
    );
  }
}
