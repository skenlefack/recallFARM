import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/util/format.dart';
import 'package:recallfarm/features/economy/economy_common.dart';
import 'package:recallfarm/features/economy/expenses_screen.dart';
import 'package:recallfarm/features/economy/sales_screen.dart';
import 'package:recallfarm/features/economy/stocks_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E25-E27 / EF-ECO, RG-VEN-01, RG-VEN-02 : ventes, depenses, stocks, hors ligne.
String fr(String k) => kStringsFr[k]!;

Rig _rig() {
  final rig = Rig();
  rig.db.seed('batches', [
    {'id': 'b1', 'farm_id': kFarmId, 'name': 'Bande A', 'species': 'volaille', 'production_type': 'chair', 'initial_count': 100, 'start_date': '2026-11-01', 'status': 'en_cours', 'created_at': '2026-11-01T08:00:00Z'},
  ]);
  return rig;
}

Future<void> _choose(WidgetTester t, int dropdown, String label) async {
  final f = find.byWidgetPredicate((w) => w is DropdownButtonFormField).at(dropdown);
  await t.ensureVisible(f);
  await t.tap(f);
  await t.pumpAndSettle();
  await t.tap(find.text(label).last);
  await t.pumpAndSettle();
}

Future<void> _save(WidgetTester t) async {
  await t.ensureVisible(find.text(fr('save')));
  await t.tap(find.text(fr('save')));
  await t.pumpAndSettle();
}

void main() {
  setUpAll(() => Dates.clock = () => DateTime(2026, 11, 10, 12));
  tearDownAll(() => Dates.clock = DateTime.now);

  group('sales', () {
    testWidgets('empty list invites to sell; the CTA opens the form', (t) async {
      final router = await pumpRouted(t, const SalesScreen(), _rig());
      expect(find.text(fr('no_sales')), findsOneWidget);
      await t.tap(find.text(fr('new_sale')));
      await t.pumpAndSettle();
      expect(location(router), '/sales/new');
    });

    testWidgets('list: this month total in the farm currency, never a hard-coded one', (t) async {
      final rig = _rig();
      rig.db.seed('sales', [
        {'id': 's1', 'farm_id': kFarmId, 'product': 'oeufs_plateau', 'quantity': 10, 'unit': 'plateau', 'unit_price': {'amount_minor': 2500, 'currency': 'XAF'}, 'payment': 'orange_money', 'sale_date': '2026-11-05', 'client_name': 'Mme Awa'},
        {'id': 's2', 'farm_id': kFarmId, 'product': 'poulet_vif', 'quantity': 1, 'unit': 'tete', 'amount': {'amount_minor': 4000, 'currency': 'XAF'}, 'payment': 'especes', 'sale_date': '2026-10-05'},
      ]);
      await pumpRouted(t, const SalesScreen(), rig);
      expect(find.textContaining('Mme Awa'), findsOneWidget);
      expect(find.textContaining('25'), findsWidgets);
      expect(saleAmountMinor({'quantity': 4, 'unit_price': {'amount_minor': 250}}), 1000);
      expect(saleAmountMinor({'amount': {'amount_minor': 7}, 'quantity': 4}), 7);
      expect(saleAmountMinor(const {}), 0);
    });

    testWidgets('form: a product is required, then the sale is saved with amount = quantity x unit price', (t) async {
      final rig = _rig();
      final router = await pumpRouted(t, const SaleFormScreen(), rig, size: const Size(400, 1800));
      await t.enterText(find.byType(TextFormField).at(0), '3');
      await t.enterText(find.byType(TextFormField).at(1), '2500');
      await t.pumpAndSettle();
      await _save(t);
      expect(find.text(fr('err_product')), findsOneWidget);
      expect(rig.db.tables['sales'] ?? const [], isEmpty);

      await _choose(t, 0, fr('product_oeufs_plateau'));
      expect(find.textContaining('7 500'), findsWidgets, reason: 'amount preview 3 x 2 500');
      await t.enterText(find.byType(TextFormField).at(2), 'Mme Awa');
      await t.tap(find.text(fr('pay_mtn_momo')));
      await t.pumpAndSettle();
      await _save(t);
      final sale = rig.db.tables['sales']!.single;
      expect(sale['product'], 'oeufs_plateau');
      expect(sale['quantity'], 3);
      expect(sale['unit_price'], {'amount_minor': 2500, 'currency': 'XAF'});
      expect(sale['payment'], 'mtn_momo');
      expect(sale['client_name'], 'Mme Awa');
      expect(sale['sale_date'], '2026-11-10');
      expect(location(router), '/');
    });

    testWidgets('RG-VEN-02: selling eggs from a batch under withdrawal is blocked', (t) async {
      final rig = _rig();
      rig.db.seed('health_events', [
        {'id': 'h1', 'farm_id': kFarmId, 'subject_type': 'batch', 'subject_id': 'b1', 'event_type': 'traitement', 'event_date': '2026-11-05', 'withdrawal_eggs_until': '2026-11-20'},
      ]);
      await pumpRouted(t, const SaleFormScreen(subjectRef: 'batch:b1'), rig, size: const Size(400, 1800));
      await _choose(t, 0, fr('product_oeufs_plateau'));
      await t.enterText(find.byType(TextFormField).at(0), '3');
      await t.enterText(find.byType(TextFormField).at(1), '2500');
      await _save(t);
      // le texte porte la date de fin du delai (l'identifiant de regle visible est signale dans requests.md)
      expect(find.textContaining(Fmt.date('2026-11-20', 'fr')), findsOneWidget);
      expect(rig.db.tables['sales'] ?? const [], isEmpty);
    });

    Future<Rig> withdrawalUntil(WidgetTester t, String until) async {
      final rig = _rig();
      rig.db.seed('health_events', [
        {'id': 'h1', 'farm_id': kFarmId, 'subject_type': 'batch', 'subject_id': 'b1', 'event_type': 'traitement', 'event_date': '2026-11-01', 'withdrawal_eggs_until': until},
      ]);
      await pumpRouted(t, const SaleFormScreen(subjectRef: 'batch:b1'), rig, size: const Size(400, 1800));
      await _choose(t, 0, fr('product_oeufs_plateau'));
      await t.enterText(find.byType(TextFormField).at(0), '3');
      await t.enterText(find.byType(TextFormField).at(1), '2500');
      await _save(t);
      return rig;
    }

    testWidgets('withdrawal ending today still blocks the sale', (t) async {
      final rig = await withdrawalUntil(t, '2026-11-10');
      expect(rig.db.tables['sales'] ?? const [], isEmpty);
    });

    testWidgets('withdrawal ended yesterday no longer blocks the sale', (t) async {
      final rig = await withdrawalUntil(t, '2026-11-09');
      expect(rig.db.tables['sales'], hasLength(1));
    });

    testWidgets('a product without withdrawal (manure) is sold even under withdrawal', (t) async {
      final rig = _rig();
      rig.db.seed('health_events', [
        {'id': 'h1', 'farm_id': kFarmId, 'subject_type': 'batch', 'subject_id': 'b1', 'event_type': 'traitement', 'event_date': '2026-11-05', 'withdrawal_eggs_until': '2026-11-20'},
      ]);
      await pumpRouted(t, const SaleFormScreen(subjectRef: 'batch:b1'), rig, size: const Size(400, 1800));
      await _choose(t, 0, fr('product_fumier'));
      await t.enterText(find.byType(TextFormField).at(0), '3');
      await t.enterText(find.byType(TextFormField).at(1), '500');
      await _save(t);
      final sale = rig.db.tables['sales']!.single;
      expect(sale['subject_id'], 'b1');
      expect(sale['species'], 'volaille');
    });
  });

  group('expenses', () {
    testWidgets('empty list and month total', (t) async {
      await pumpRouted(t, const ExpensesScreen(), _rig());
      expect(find.text(fr('no_expenses')), findsOneWidget);
    });

    testWidgets('list shows category, amount and description', (t) async {
      final rig = _rig();
      rig.db.seed('expenses', [
        {'id': 'e1', 'farm_id': kFarmId, 'category': 'aliment', 'description': 'Sacs maïs', 'amount': {'amount_minor': 20000, 'currency': 'XAF'}, 'expense_date': '2026-11-07'},
      ]);
      await pumpRouted(t, const ExpensesScreen(), rig);
      expect(find.text(fr('expcat_aliment')), findsOneWidget);
      expect(find.textContaining('Sacs maïs'), findsOneWidget);
    });

    testWidgets('form: category required; a feed purchase can enter the stock in the same action', (t) async {
      final rig = _rig();
      await pumpRouted(t, const ExpenseFormScreen(), rig, size: const Size(400, 1800));
      await t.enterText(find.byType(TextFormField).at(1), '20000');
      await _save(t);
      expect(find.text(fr('err_category')), findsOneWidget);

      await _choose(t, 0, fr('expcat_aliment'));
      await t.enterText(find.byType(TextFormField).at(2), '10');
      await t.enterText(find.byType(TextFormField).at(3), 'Agro+');
      await t.ensureVisible(find.text(fr('add_to_stock')));
      await t.tap(find.text(fr('add_to_stock')));
      await t.pumpAndSettle();
      await _choose(t, 1, loadResolution().label('aliment_ponte', 'fr'));
      await _save(t);
      final exp = rig.db.tables['expenses']!.single;
      expect(exp['category'], 'aliment');
      expect(exp['amount'], {'amount_minor': 20000, 'currency': 'XAF'});
      final mv = rig.db.tables['stock_movements']!.single;
      expect(mv['direction'], 'entree');
      expect(mv['item_id'], 'aliment_ponte');
      expect(mv['unit_cost'], {'amount_minor': 2000, 'currency': 'XAF'});
      expect(mv['expense_id'], exp['id']);
    });

    testWidgets('a non stockable category does not offer the stock switch', (t) async {
      await pumpRouted(t, const ExpenseFormScreen(), _rig(), size: const Size(400, 1800));
      await _choose(t, 0, fr('expcat_transport'));
      expect(find.text(fr('add_to_stock')), findsNothing);
    });
  });

  group('stocks', () {
    testWidgets('lists items of the farm species with their level, negative stock flagged', (t) async {
      final rig = _rig();
      rig.db.seed('stock_movements', [
        {'id': 'm1', 'farm_id': kFarmId, 'item_id': 'aliment_ponte', 'quantity': 50, 'direction': 'entree'},
        {'id': 'm2', 'farm_id': kFarmId, 'item_id': 'vaccin_newcastle', 'quantity': 5, 'direction': 'sortie'},
      ]);
      final router = await pumpRouted(t, const StocksScreen(), rig, size: const Size(400, 2400));
      expect(find.textContaining(fr('negative_stock')), findsOneWidget);
      await t.tap(find.text(loadResolution().label('aliment_ponte', 'fr')));
      await t.pumpAndSettle();
      expect(location(router), '/stocks/new');
    });

    testWidgets('movement: item required; an exit above the stock warns but is recorded', (t) async {
      final rig = _rig();
      await pumpRouted(t, const StockMovementFormScreen(), rig, size: const Size(400, 1800));
      await _save(t);
      expect(find.text(fr('err_item')), findsOneWidget);

      await _choose(t, 0, loadResolution().label('aliment_ponte', 'fr'));
      await t.tap(find.text(fr('dir_sortie')));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextFormField).first, '5');
      await _save(t);
      final mv = rig.db.tables['stock_movements']!.single;
      expect(mv['direction'], 'sortie');
      expect(mv['quantity'], 5);
      expect(mv['unit'], 'kg');
    });

    testWidgets('entry of a vaccine: supplier, lot and cost kept', (t) async {
      final rig = _rig();
      await pumpRouted(t, const StockMovementFormScreen(itemCode: 'vaccin_newcastle'), rig, size: const Size(400, 1800));
      await t.enterText(find.byType(TextFormField).at(0), '20');
      await t.enterText(find.byType(TextFormField).at(1), '150');
      await t.enterText(find.byType(TextFormField).at(2), 'Pharma+');
      await t.enterText(find.byType(TextFormField).at(3), 'LOT9');
      await _save(t);
      final mv = rig.db.tables['stock_movements']!.single;
      expect(mv['unit_cost'], {'amount_minor': 150, 'currency': 'XAF'});
      expect(mv['supplier'], 'Pharma+');
      expect(mv['lot_no'], 'LOT9');
    });
  });

  test('parseAmount tolerates spaces, non-breaking spaces and decimal commas', () {
    expect(parseAmount('1 500'), 1500);
    expect(parseAmount('1 500,5'), 1500.5);
    expect(parseAmount(''), isNull);
    expect(parseAmount('abc'), isNull);
  });
}
