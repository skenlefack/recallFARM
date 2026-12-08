import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/data/providers.dart';
import '../../core/params/resolution.dart';

/// A plan card model built from `GET /plans?country=` or, offline, from the resolved packs (`plan` + `plan_price`).
/// Plans marked `retired` in the pack (Decouverte since D-11) are not offered; the server no longer lists them
/// (contract inscription-essai 0.4.0, `x-changes-to-existing` GET /v1/plans).
class PlanInfo {
  PlanInfo({required this.code, required this.monthlyMinor, required this.yearlyMinor, required this.features});
  final String code;
  final int? monthlyMinor;
  final int? yearlyMinor;
  final List<String> features;

  /// Plans of the packs that have a price in the country (`plan_price`), not retired, by rank.
  static List<PlanInfo> fromPacks(Resolution res) {
    final plans = [
      for (final p in res.ofKind('plan'))
        if (p['retired'] != true && p['code'] != null && res.get('plan_price', p['code'].toString()) != null) p
    ]..sort((a, b) => ((a['rank'] as num?) ?? 0).compareTo((b['rank'] as num?) ?? 0));
    return [
      for (final p in plans)
        PlanInfo(
          code: p['code'].toString(),
          monthlyMinor: (res.get('plan_price', p['code'].toString())?['monthly_minor'] as num?)?.toInt(),
          yearlyMinor: (res.get('plan_price', p['code'].toString())?['yearly_minor'] as num?)?.toInt(),
          features: [for (final f in (p['features'] as List? ?? const [])) f.toString()],
        ),
    ];
  }

  static List<PlanInfo> fromApi(List<Map<String, dynamic>> rows) => [
        for (final r in rows)
          PlanInfo(
            code: (r['code'] ?? r['plan']).toString(),
            monthlyMinor: _minor(r['monthly'] ?? r['price_monthly'] ?? r['monthly_minor']),
            yearlyMinor: _minor(r['yearly'] ?? r['price_yearly'] ?? r['yearly_minor']),
            features: [for (final f in (r['features'] as List? ?? const [])) f.toString()],
          )
      ];

  static int? _minor(Object? v) {
    if (v is num) return v.toInt();
    if (v is Map && v['amount_minor'] is num) return (v['amount_minor'] as num).toInt();
    return null;
  }
}

/// Trial offer of the country (`TrialOfferView` of `GET /v1/plans`, or the `trial` object of the packs offline):
/// code, plan whose features are given, duration and trial quotas. Nothing about the trial is written in the code.
class TrialOffer {
  const TrialOffer({required this.code, required this.plan, required this.durationDays, required this.quotas, required this.fromServer});

  final String code;
  final String plan;
  final int durationDays;
  final Map<String, int> quotas;

  /// Given by `GET /v1/plans` (true) or read from the packs while offline (false).
  final bool fromServer;

  static TrialOffer? parse(Object? raw, {required bool fromServer}) {
    if (raw is! Map) return null;
    final code = raw['code'];
    final plan = raw['plan'];
    final days = raw['duration_days'];
    if (code is! String || plan is! String || days is! num) return null;
    final q = raw['quotas'];
    return TrialOffer(
      code: code,
      plan: plan,
      durationDays: days.toInt(),
      quotas: {
        if (q is Map)
          for (final e in q.entries)
            if (e.value is num) e.key.toString(): (e.value as num).toInt(),
      },
      fromServer: fromServer,
    );
  }
}

/// A payment method of the country pack (`GET /plans` → `payment_methods`).
class PayMethod {
  const PayMethod(this.code, this.label);
  final String code;
  final String label;
}

/// Plans, payment methods and trial offer of the country. Online: `GET /plans`; offline: packs.
class PlansCatalog {
  const PlansCatalog(this.plans, this.methods, {this.trial});
  final List<PlanInfo> plans;
  final List<PayMethod> methods;

  /// Trial offer; null when the server says there is none (`trial: null`, x-public-page.if_trial_null) or, offline,
  /// when the packs declare none.
  final TrialOffer? trial;

  static List<PayMethod> methodsFromApi(Object? raw) => [
        for (final m in (raw as List? ?? const []))
          if (m is Map && m['code'] != null) PayMethod(m['code'].toString(), (m['label'] ?? m['code']).toString()),
      ];

  static List<PayMethod> methodsFromPacks(Resolution res) => [
        for (final o in res.ofKind('payment_method')) PayMethod(o['code'].toString(), (o['label'] ?? o['code']).toString()),
      ];

  static TrialOffer? trialFromPacks(Resolution res) {
    final objects = res.ofKind('trial');
    return objects.isEmpty ? null : TrialOffer.parse(objects.first, fromServer: false);
  }
}

final plansProvider = FutureProvider.autoDispose<PlansCatalog>((ref) async {
  final res = await ref.watch(resolutionProvider.future);
  final farm = await ref.watch(currentFarmProvider.future);
  try {
    final body = await ref.read(apiClientProvider).get('/plans', query: {if (farm?.country != null) 'country': farm!.country!});
    final plans = PlanInfo.fromApi(ApiClient.asList(body));
    final methods = PlansCatalog.methodsFromApi(body['payment_methods']);
    if (plans.isNotEmpty) {
      return PlansCatalog(
        plans,
        methods.isNotEmpty ? methods : PlansCatalog.methodsFromPacks(res),
        trial: TrialOffer.parse(body['trial'], fromServer: true),
      );
    }
  } on ApiException {
    // offline: packs
  }
  return PlansCatalog(PlanInfo.fromPacks(res), PlansCatalog.methodsFromPacks(res), trial: PlansCatalog.trialFromPacks(res));
});
