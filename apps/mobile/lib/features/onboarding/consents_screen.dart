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
import 'consent_strings.dart';
import 'onboarding_scaffold.dart';
import '../usage_events.dart';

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

/// Scopes that are given PER ORGANISATION (dossier 03 section 8, EF-CON-02, RG-CON-01): the server refuses them
/// without `organisation_id` for an organisation the farmer belongs to.
const kOrgConsentScopes = {'partage_organisation', 'partage_veterinaire'};

/// State key of a consent: the scope, plus `@<organisation id>` for an organisation scope.
String consentKey(String scope, [String? organisationId]) =>
    organisationId == null || organisationId.isEmpty ? scope : '$scope@$organisationId';

/// One consent box: a global scope, or an organisation scope of ONE organisation the farmer belongs to.
class ConsentItem {
  const ConsentItem(this.scope, {this.organisationId, this.organisationName, this.former = false});
  final String scope;
  final String? organisationId;
  final String? organisationName;

  /// Organisation the farmer no longer belongs to, consent still granted.
  final bool former;
  String get key => consentKey(scope, organisationId);
}

/// The boxes to show: every scope once, and the organisation scopes once per organisation of the memberships
/// (`GET /me`: `organisation_id`, `organisation_name`). A farmer without organisation has no organisation box:
/// there is nobody to share with.
///
/// [stored] (optional): the stored state (`ConsentStore.load`). An organisation scope still granted for an organisation
/// that is no longer in the memberships (membership withdrawn) keeps its box, named "former organisation", so that
/// the farmer can still withdraw it (M2); [pending]: keys with a change not sent yet: the consent stays true on the server until it is withdrawn.
List<ConsentItem> consentItems(List<Map<String, dynamic>> memberships, {Map<String, bool> stored = const {}, Set<String> pending = const {}}) {
  final orgs = <String, String>{};
  for (final m in memberships) {
    final id = m['organisation_id']?.toString();
    if (id == null || id.isEmpty) continue;
    orgs.putIfAbsent(id, () => (m['organisation_name'] ?? '').toString());
  }
  return [
    for (final scope in kConsentScopes)
      if (kOrgConsentScopes.contains(scope)) ...[
        for (final o in orgs.entries) ConsentItem(scope, organisationId: o.key, organisationName: o.value),
        // Still granted, or a withdrawal not sent yet (the box stays, with its "waiting to be sent" mention).
        for (final key in {...stored.keys, ...pending})
          if (key.startsWith('$scope@') &&
              (stored[key] == true || pending.contains(key)) &&
              !orgs.containsKey(key.substring(scope.length + 1)))
            ConsentItem(scope, organisationId: key.substring(scope.length + 1), former: true),
      ] else
        ConsentItem(scope),
  ];
}

/// 422 RG-CON-01 on the attachment of a farm to an organisation: the consent of this organisation comes first.
bool isConsentRequired(ApiException e) => e.status == 422 && e.code == 'RG-CON-01';

/// Local copy of the latest consent per scope (kv `consents`) + queued POST /me/consents.
const _maxPages = 20;
const _pageLimit = 500;

class ConsentStore {
  ConsentStore(this.db);
  final LocalDb db;

  /// Latest state per key (scope, or `scope@organisation`): every global scope is present (false by default),
  /// the organisation keys only once recorded or read from the server.
  Future<Map<String, bool>> load() async {
    final j = await db.getKvJson('consents') ?? {};
    return {
      for (final s in kConsentScopes) s: j[s] == true,
      for (final e in j.entries)
        if (e.key.contains('@')) e.key: e.value == true,
    };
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
          final rawScope = r['scope']?.toString();
          if (rawScope == null) continue;
          // One state per (scope, organisation): a refusal given to organisation A never hides an agreement given to B.
          final orgId = r['organisation_id']?.toString();
          final scope = kOrgConsentScopes.contains(rawScope) ? consentKey(rawScope, orgId) : rawScope;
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

  /// Keys (scope, or scope@organisation) whose consent is queued and not yet sent.
  Future<Set<String>> pendingKeys() async {
    final out = <String>{};
    for (final a in await db.pendingActions()) {
      final body = a.payload['body'];
      if (a.payload['path'] == '/me/consents' && body is Map) {
        out.add(consentKey(body['scope'].toString(), body['organisation_id']?.toString()));
      }
    }
    return out;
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
      final at = e.key.indexOf('@');
      final scope = at < 0 ? e.key : e.key.substring(0, at);
      final orgId = at < 0 ? null : e.key.substring(at + 1);
      bool? lastQueued;
      for (final a in await db.pendingActions()) {
        final body = a.payload['body'];
        if (a.payload['path'] == '/me/consents' &&
            body is Map &&
            body['scope'] == scope &&
            body['organisation_id']?.toString() == orgId) {
          lastQueued = body['granted'] == true;
        }
      }
      current[e.key] = e.value;
      if (lastQueued != e.value) {
        await db.setKvAndQueueAction('consents', jsonEncode(current), 'POST', '/me/consents', {
          'id': Ids.newId(),
          'scope': scope,
          'granted': e.value,
          'text_version': kConsentTextVersion,
          if (orgId != null) 'organisation_id': orgId,
          'channel': 'app',
        });
      } else {
        await db.setKvJson('consents', current);
      }
    }
  }
}

/// Title of a consent box: the organisation scopes name the organisation.
String consentTitle(BuildContext context, ConsentItem item) => item.organisationId == null
    ? context.tr('consent_${item.scope}')
    : item.former
        ? context.trCo('consent_former_${item.scope}')
        : context.trCo('consent_org_${item.scope}', {'org': _orgName(context, item)});

String consentDescription(BuildContext context, ConsentItem item) => item.organisationId == null
    ? context.tr('consent_${item.scope}_desc')
    : context.trCo('consent_org_${item.scope}_desc');

String _orgName(BuildContext context, ConsentItem item) =>
    (item.organisationName ?? '').isEmpty ? context.trCo('consent_org_unnamed') : item.organisationName!;

/// E03 — consents: CGU mandatory, other boxes optional.
class ConsentsScreen extends ConsumerStatefulWidget {
  const ConsentsScreen({super.key});

  @override
  ConsumerState<ConsentsScreen> createState() => _ConsentsScreenState();
}

class _ConsentsScreenState extends ConsumerState<ConsentsScreen> {
  Map<String, bool> _choices = {};
  List<ConsentItem> _items = const [];
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    // One box per organisation the farmer belongs to (GET /me, memberships): EF-CON-02.
    _items = consentItems(ref.read(sessionProvider).memberships);
    _choices = {for (final i in _items) i.key: false};
    _prefill();
  }

  /// Consents already known locally (read from the server at sign-in) are shown ticked.
  Future<void> _prefill() async {
    final known = await ConsentStore(ref.read(localDbProvider)).load();
    if (!mounted) return;
    setState(() {
      for (final e in known.entries) {
        if (e.value && _choices.containsKey(e.key)) _choices[e.key] = true;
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
    return TrackedScreen('E03', OnboardingScaffold(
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
          for (final item in _items)
            CheckboxListTile(
              value: _choices[item.key],
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              onChanged: (v) => setState(() => _choices[item.key] = v ?? false),
              title: Text(
                consentTitle(context, item) + (item.scope == 'cgu_confidentialite' ? ' *' : ''),
                style: RfType.body(size: 14, color: RfColors.text),
              ),
              subtitle: Text(consentDescription(context, item),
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
    ));
  }
}
