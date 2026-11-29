// E65 on a new phone: consents granted elsewhere come from GET /me/consents, and one toggle
// sends one POST for its own scope only (never a withdrawal of the others). EF-CON-01.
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
            {'scope': 'partage_veterinaire', 'granted': true},
          ],
          'next_cursor': null,
        };
      }
      throw offlineError();
    }));
    await pumpScreen(t, const MyDataScreen(), rig);
    await t.pumpAndSettle();
    final switches = t.widgetList<SwitchListTile>(find.byType(SwitchListTile)).toList();
    expect(switches.where((s) => s.value), hasLength(2));
    await t.scrollUntilVisible(find.text('Recevoir des SMS'), 100);
    final sms = find.widgetWithText(SwitchListTile, 'Recevoir des SMS');
    expect(sms, findsOneWidget);
    await t.tap(sms);
    await t.pumpAndSettle();
    final posts = rig.db.queued.where((q) => q.$1 == 'POST' && q.$2 == '/me/consents').toList();
    expect(posts, hasLength(1));
    expect(posts.single.$3!['scope'], 'messages_sms');
    expect(posts.single.$3!['granted'], true);
  });
}
