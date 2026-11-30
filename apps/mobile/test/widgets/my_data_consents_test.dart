// E65 on a new phone: consents granted elsewhere come from GET /me/consents, and one toggle
// sends one POST for its own scope only (never a withdrawal of the others). EF-CON-01.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';

import 'harness.dart';

void main() {
  testWidgets('server consents are shown and a toggle queues a single POST', (t) async {
    final rig = Rig(api: FakeApi((m, p, b) {
      if (m == 'GET' && p == '/me/consents') {
        return {
          'data': [
            {'scope': 'cgu_confidentialite', 'granted': true},
            {'scope': 'partage_veterinaire', 'granted': true, 'organisation_id': kOrgId},
          ],
          'next_cursor': null,
        };
      }
      throw offlineError();
    }));
    rig.session.memberships = [orgMembership()];
    await pumpScreen(t, const MyDataScreen(), rig);
    await t.pumpAndSettle();
    final switches = t.widgetList<SwitchListTile>(find.byType(SwitchListTile)).toList();
    expect(switches.where((s) => s.value), hasLength(2));
    await t.scrollUntilVisible(find.text('Recevoir des SMS'), 100);
    final sms = find.widgetWithText(SwitchListTile, 'Recevoir des SMS');
    expect(sms, findsOneWidget);
    await t.ensureVisible(sms); // the org boxes added above push it to the screen edge
    await t.pumpAndSettle();
    await t.tap(sms);
    await t.pumpAndSettle();
    final posts = rig.db.queued.where((q) => q.$1 == 'POST' && q.$2 == '/me/consents').toList();
    expect(posts, hasLength(1));
    expect(posts.single.$3!['scope'], 'messages_sms');
    expect(posts.single.$3!['granted'], true);
  });

  testWidgets('switches are locked while the server state is being read, then usable', (t) async {
    final gate = Completer<void>();
    final rig = Rig(api: FakeApi((m, p, b) async {
      await gate.future;
      return {'data': <Map<String, dynamic>>[], 'next_cursor': null};
    }));
    await pumpScreen(t, const MyDataScreen(), rig);
    await t.pump(const Duration(milliseconds: 100));
    var switches = t.widgetList<SwitchListTile>(find.byType(SwitchListTile)).toList();
    expect(switches, isNotEmpty);
    expect(switches.every((s) => s.onChanged == null), isTrue);
    gate.complete();
    await t.pumpAndSettle();
    switches = t.widgetList<SwitchListTile>(find.byType(SwitchListTile)).toList();
    expect(switches.every((s) => s.onChanged != null), isTrue);
  });
}
