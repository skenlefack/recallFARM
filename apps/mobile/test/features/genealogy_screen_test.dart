import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/features/genealogy/genealogy_screen.dart';

import '../widgets/harness.dart';

/// E25 / EF-GEN : simulation de saillie, calcul local hors ligne (Wright),
/// resultat serveur en ligne, droit « genealogie » requis.
const _pro = EntitlementState(plan: 'pro', features: {'genealogie'}, quotas: {}, status: 'active', verified: true);

Map<String, dynamic> _dog(String id, String name, String sex, {String? sire, String? dam}) => {
      'id': id,
      'farm_id': kFarmId,
      'name': name,
      'sex': sex,
      'breed': 'Berger',
      'birth_date': '2022-03-01',
      'sire_id': sire,
      'dam_id': dam,
      'created_at': '2026-01-01T00:00:00Z',
    };

/// Two half-siblings share the grandsire "Papy": mating them is risky.
Rig _rig({bool online = false, ApiHandler? handler, EntitlementState ent = _pro, bool pair = true}) {
  final rig = Rig(online: online, entitlements: ent, api: FakeApi(handler ?? (m, p, b) => throw offlineError()));
  rig.db.seed('dogs', [
    _dog('papy', 'Papy', 'M'),
    _dog('maman1', 'Mamie', 'F'),
    _dog('sire1', 'Rex', 'M', sire: 'papy', dam: 'maman1'),
    if (pair) _dog('dam1', 'Luna', 'F', sire: 'papy', dam: 'maman1'),
    if (pair) _dog('free1', 'Tom', 'M'),
  ]);
  return rig;
}

/// Tall surface: the result card sits below the fold of a lazy ListView.
Future<void> _pump(WidgetTester t, Widget w, Rig r) =>
    pumpScreen(t, w, r, size: const Size(400, 1800), textScale: 1.0);

void main() {
  testWidgets('without the genealogie entitlement the screen is locked', (t) async {
    await _pump(t, const GenealogyScreen(), _rig(ent: EntitlementState.free));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Simuler une saillie'), findsOneWidget);
    expect(find.text('Choisir'), findsNothing);
  });

  testWidgets('no female breeder: invites to add a pair', (t) async {
    final rig = Rig(entitlements: _pro);
    rig.db.seed('dogs', [_dog('m', 'Rex', 'M')]);
    await _pump(t, const GenealogyScreen(), rig);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('Ajoutez un mâle et une femelle'), findsOneWidget);
  });

  testWidgets('nothing chosen yet: asks for a pair, actions disabled', (t) async {
    await _pump(t, const GenealogyScreen(), _rig());
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Choisissez un mâle et une femelle.'), findsOneWidget);
    expect(find.text('Choisir'), findsNWidgets(2));
  });

  testWidgets('preselected pair: pedigree drawn, no request and no result before a pick', (t) async {
    final rig = _rig();
    await _pump(t, const GenealogyScreen(sireId: 'sire1', damId: 'dam1'), rig);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Coefficient de consanguinité'), findsNothing);
    expect(find.text('Rex'), findsOneWidget);
    expect(find.text('Luna'), findsOneWidget);
    expect(rig.api.calls, isEmpty);
  });

  testWidgets('picking both parents from the sheets computes the verdict', (t) async {
    final rig = _rig();
    await _pump(t, const GenealogyScreen(), rig);
    await t.pump(const Duration(milliseconds: 300));
    await t.tap(find.text('Choisir').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Tom'));
    await t.pumpAndSettle();
    await t.tap(find.text('Choisir'));
    await t.pumpAndSettle();
    await t.tap(find.text('Luna').last);
    await t.pumpAndSettle();
    expect(find.text('Aucun ancêtre commun connu : accouplement acceptable.'), findsOneWidget);
    expect(find.textContaining('calculé sur le téléphone'), findsOneWidget);
  });

  testWidgets('related pair offline: risky verdict naming Papy', (t) async {
    await _pump(t, const GenealogyScreen(sireId: 'sire1', damId: 'dam1'), _rig());
    await t.pump(const Duration(milliseconds: 300));
    // the screen computes on a pick; open the sire sheet and re-pick Rex
    await t.tap(find.text('Rex').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Rex').last);
    await t.pumpAndSettle();
    expect(find.textContaining('Papy'), findsWidgets);
    expect(find.textContaining('calculé sur le téléphone'), findsOneWidget);
  });

  testWidgets('online: the server verdict is shown, no "computed locally" note', (t) async {
    final rig = _rig(online: true, handler: (m, p, b) {
      if (p == '/mating-checks') {
        return {'expected_coef': 0.0, 'verdict': 'ok', 'common_ancestors': [], 'threshold': 0.0625, 'complete': true};
      }
      throw offlineError();
    });
    await _pump(t, const GenealogyScreen(sireId: 'sire1', damId: 'dam1'), rig);
    await t.pump(const Duration(milliseconds: 300));
    await t.tap(find.text('Rex').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Rex').last);
    await t.pumpAndSettle();
    expect(rig.api.count('POST', '/mating-checks'), 1);
    expect(find.textContaining('calculé sur le téléphone'), findsNothing);
    expect(find.text('Aucun ancêtre commun connu : accouplement acceptable.'), findsOneWidget);
  });

  testWidgets('online but plan refused by the server: falls back to the local computation', (t) async {
    final rig = _rig(online: true, handler: (m, p, b) {
      if (p == '/mating-checks') throw ApiException(code: 'PLAN_REQUIRED', message: 'plan', status: 402);
      throw offlineError();
    });
    await _pump(t, const GenealogyScreen(sireId: 'sire1', damId: 'dam1'), rig);
    await t.pump(const Duration(milliseconds: 300));
    await t.tap(find.text('Rex').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Rex').last);
    await t.pumpAndSettle();
    expect(find.textContaining('calculé sur le téléphone'), findsOneWidget);
  });

  testWidgets('"Voir les mâles" ranks sires by expected coefficient and picking one selects it', (t) async {
    final rig = _rig();
    await _pump(t, const GenealogyScreen(sireId: 'sire1', damId: 'dam1'), rig);
    await t.pump(const Duration(milliseconds: 300));
    await t.tap(find.text('Voir les mâles'));
    await t.pumpAndSettle();
    expect(find.text('Tom'), findsWidgets);
    await t.tap(find.text('Tom').last);
    await t.pumpAndSettle();
    expect(find.text('Aucun ancêtre commun connu : accouplement acceptable.'), findsOneWidget);
    await t.tap(find.text('Planifier'));
    await t.pump();
    expect(find.textContaining('prochaine version'), findsOneWidget);
  });
}
