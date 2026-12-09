import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/params/resolution.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/util/ids.dart';
import '../../core/widgets/common.dart';
import 'onboarding_scaffold.dart';
import '../usage_events.dart';

const _draftKey = 'farm_setup_draft';

/// E04 — farm creation (works offline; pushed by the sync engine).
class FarmSetupScreen extends ConsumerStatefulWidget {
  const FarmSetupScreen({super.key});

  @override
  ConsumerState<FarmSetupScreen> createState() => _FarmSetupScreenState();
}

class _FarmSetupScreenState extends ConsumerState<FarmSetupScreen> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _region = TextEditingController();
  final _area = TextEditingController();
  final _manager = TextEditingController();
  /// No default: the farmer picks among the published country packs.
  String? _country;
  bool _calendar = true;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _manager.text = ref.read(sessionProvider).name ?? '';
  }

  @override
  void dispose() {
    _name.dispose();
    _region.dispose();
    _area.dispose();
    _manager.dispose();
    super.dispose();
  }

  Future<void> _save(List<ParamPack> packs) async {
    if (!(_form.currentState?.validate() ?? false)) return;
    final country = _country;
    if (country == null) return;
    final currency = countryCurrency(packs, country);
    if (currency == null) return; // the server refuses a farm without currency (422); button is disabled then
    setState(() => _busy = true);
    try {
      await _persist(country, currency);
    } catch (e, st) {
      // saveFarm / resolve / saveTask failed: log the cause, say so, unlock the button.
      debugPrint('FarmSetupScreen: $e\n$st');
      if (mounted) showSnack(context, context.tr('error_generic'));
    } finally {
      // Success without a step change, or an error: the button must never stay locked.
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _persist(String country, String currency) async {
    final session = ref.read(sessionProvider);
    final repo = ref.read(repositoryProvider);
    final paramsRepo = ref.read(paramsRepositoryProvider);
    final db = ref.read(localDbProvider);
    // Id draft (kv): a retry after a partial failure, a rebuilt screen or a killed app
    // upserts the same farm and the same tasks (UUID v4 created once, erased on success).
    final draft = await db.getKvJson(_draftKey) ?? {};
    final farmId = (draft['farm_id'] as String?) ?? Ids.newId();
    final taskIds = {...?(draft['task_ids'] as Map?)?.cast<String, String>()};
    if (draft['farm_id'] != null && session.farmId == farmId && await repo.farm(farmId) != null) {
      // The app was killed after `setFarm` and before the draft was erased: the farm of the draft is already
      // the session's, it is not created again.
      await db.setKv(_draftKey, null);
      return;
    }
    await db.setKvJson(_draftKey, {'farm_id': farmId, 'task_ids': taskIds});
    final area = double.tryParse(_area.text.replaceAll(',', '.'));
    await repo.saveFarm({
      'id': farmId,
      'name': _name.text.trim(),
      'speculations': session.speculations,
      'country': country,
      if (_region.text.trim().isNotEmpty) 'region': _region.text.trim(),
      'currency': currency,
      if (area != null) 'area_ha': area,
      if (_manager.text.trim().isNotEmpty) 'manager_name': _manager.text.trim(),
    });
    if (_calendar) {
      // EF-ONB-04: activate the speculation's standard calendar (pack task templates).
      final res = await paramsRepo.resolve(country: country, speculations: session.speculations, farmId: farmId);
      // Templates of batch production only when the farm's resolution declares the batch entity (pack, not name).
      final hasChair = res.entities.containsKey('batch');
      var index = 0;
      for (final t in res.ofKind('task_template')) {
        final key = '${index++}:${t['code']}';
        if (t['production_type'] == 'chair' && !hasChair) continue;
        if (!taskIds.containsKey(key)) {
          taskIds[key] = Ids.newId();
          await db.setKvJson(_draftKey, {'farm_id': farmId, 'task_ids': taskIds});
        }
        final trigger = t['trigger'];
        final every = trigger is Map ? (trigger['every_days'] as num?)?.toInt() : null;
        await repo.saveTask({
          'id': taskIds[key],
          'farm_id': farmId,
          'template_id': t['code'],
          'title': res.label(t['code'].toString(), session.language),
          'category': t['category'],
          'due_date': Dates.today(),
          'recurrence': every == 1 ? 'FREQ=DAILY' : (every == 7 ? 'FREQ=WEEKLY' : null),
          'status': 'a_faire',
        });
      }
    }
    // The farm becomes the session's and the draft is erased in ONE transaction: killed before, the next launch
    // finds the draft (same id, upsert); after, the farm is set and the draft gone. Never a second farm.
    await session.setFarm(farmId, clearKv: const [_draftKey]);
  }

  @override
  Widget build(BuildContext context) {
    final packsAsync = ref.watch(_packsProvider);
    final packs = packsAsync.valueOrNull ?? const <ParamPack>[];
    final countries = {
      for (final p in packs)
        if (p.level == 'pays' && p.country != null) p.country!: ''
    };
    final country = _country;
    final currency = country == null ? null : countryCurrency(packs, country);
    final currencyMissing = country != null && currency == null;
    return TrackedScreen('E04', OnboardingScaffold(
      step: 4,
      title: context.tr('onb_farm_title'),
      subtitle: context.tr('onb_farm_subtitle'),
      body: Form(
        key: _form,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextFormField(
              controller: _name,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(labelText: '${context.tr('farm_name')} *', hintText: 'Ferme de Mfou'),
              validator: (v) {
                final t = v?.trim() ?? '';
                if (t.length < 3 || t.length > 80) return context.tr('err_farm_name');
                return null;
              },
            ),
            const SizedBox(height: 14),
            DropdownButtonFormField<String>(
              initialValue: countries.containsKey(_country) ? _country : null,
              dropdownColor: RfColors.panel,
              decoration: InputDecoration(labelText: '${context.tr('country')} *'),
              items: [
                for (final c in countries.keys)
                  DropdownMenuItem(value: c, child: Text(context.tr('country_$c'))),
              ],
              validator: (v) => v == null ? context.tr('err_country') : null,
              onChanged: (v) => setState(() => _country = v),
            ),
            const SizedBox(height: 6),
            if (currency != null)
              Text(context.tr('currency_is', {'currency': currency}),
                  style: RfType.body(size: 12, color: RfColors.textMuted)),
            if (currencyMissing)
              Text(context.tr('currency_unknown'), style: RfType.body(size: 12, color: RfColors.textMuted)),
            const SizedBox(height: 14),
            TextFormField(controller: _region, decoration: InputDecoration(labelText: context.tr('region'))),
            const SizedBox(height: 14),
            TextFormField(
              controller: _area,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(labelText: context.tr('area_ha')),
              validator: (v) {
                if (v == null || v.trim().isEmpty) return null;
                final n = double.tryParse(v.replaceAll(',', '.'));
                return n == null || n < 0 ? context.tr('err_number') : null;
              },
            ),
            const SizedBox(height: 14),
            TextFormField(controller: _manager, decoration: InputDecoration(labelText: context.tr('manager'))),
            const SizedBox(height: 10),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              value: _calendar,
              onChanged: (v) => setState(() => _calendar = v),
              title: Text(context.tr('activate_calendar'), style: RfType.body(size: 14, color: RfColors.text)),
              subtitle: Text(context.tr('activate_calendar_desc'),
                  style: RfType.body(size: 12, color: RfColors.textMuted)),
            ),
            Text(context.tr('gps_later'), style: RfType.body(size: 12, color: RfColors.textMuted)),
          ],
        ),
      ),
      actions: PillButton(
        label: context.tr('save'),
        fontSize: 16,
        padding: const EdgeInsets.all(16),
        expand: true,
        busy: _busy,
        onPressed: currencyMissing ? null : () => _save(packs),
      ),
    ));
  }
}

final _packsProvider = FutureProvider<List<ParamPack>>((ref) => ref.read(paramsRepositoryProvider).allPacks());
