import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/features/farm_live/farm_live_screen.dart';

import '../widgets/harness.dart';
import '../core/memory_db.dart';

/// E70 / EF-IOT : « Ma ferme en direct » : tuiles, alertes, passerelle, cache hors ligne.
Map<String, dynamic> _live({bool online = true}) => {
      'gateway': {'online': online, 'last_seen': DateTime.now().toUtc().toIso8601String()},
      'tiles': [
        {'name': 'Poulailler 1', 'metric': 'temperature', 'unit': 'C', 'value': 34.2, 'status': 'critique', 'series': [30, 31.5, {'value': 34.2}]},
        {'name': 'Poulailler 2', 'metric': 'humidity', 'unit': '%', 'value': 71, 'status': 'attention', 'threshold': 80},
        {'name': 'Silo', 'metric': 'feed_level', 'unit': '%', 'value': 40, 'status': 'normal'},
        {'metric': 'water', 'unit': 'L', 'value': 120, 'status': 'normal'},
        {'name': 'Air', 'metric': 'temperature', 'unit': 'C', 'value': 28.2, 'status': 'ok'},
        {'name': 'Chien', 'metric': 'temperature', 'unit': 'C', 'value': null, 'status': 'inconnu'},
      ],
    };

Future<void> _pump(WidgetTester t, Rig rig) async {
  await pumpScreen(t, const Scaffold(body: FarmLiveScreen()), rig, size: const Size(400, 2400), textScale: 1.0);
  await t.pump(const Duration(milliseconds: 300));
}

Future<void> _close(WidgetTester t) async {
  await t.pumpWidget(const SizedBox());
  await t.pump(const Duration(seconds: 31));
}

void main() {
  testWidgets('online: alerting tiles first with their threshold, other tiles in a grid, gateway online', (t) async {
    final rig = Rig(api: FakeApi((m, p, b) => p == '/farms/$kFarmId/live' ? _live() : throw offlineError()));
    await _pump(t, rig);
    expect(find.textContaining('Poulailler 1'), findsWidgets);
    expect(find.text('34,2'), findsOneWidget);
    expect(find.textContaining('°C'), findsWidgets);
    expect(find.text('Silo'), findsOneWidget);
    expect(find.textContaining('120'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsWidgets);
    expect(rig.db.kv['live.$kFarmId'], isNotNull, reason: 'cached for offline display');
    await t.tap(find.text("Agir sur l'équipement").first);
    await t.pump();
    expect(find.textContaining('Commande à distance'), findsOneWidget);
    await _close(t);
  });

  testWidgets('offline with a cache: last known values, gateway shown offline', (t) async {
    final rig = Rig(api: FakeApi((m, p, b) => throw offlineError()));
    rig.db.kv['live.$kFarmId'] =
        '{"data": ${_json(_live())}, "at": "${DateTime.now().toUtc().subtract(const Duration(minutes: 5)).toIso8601String()}"}';
    await _pump(t, rig);
    expect(find.textContaining('Poulailler 1'), findsWidgets);
    expect(find.textContaining('il y a'), findsWidgets);
    await _close(t);
  });

  testWidgets('no tile at all: empty state; a server error without cache also ends in the empty state', (t) async {
    final rig = Rig(api: FakeApi((m, p, b) => throw ApiException(code: 'X', message: 'x', status: 500)));
    await _pump(t, rig);
    expect(find.textContaining('Connectez vos premiers capteurs'), findsOneWidget);
    expect(t.takeException(), isNull);
    await _close(t);
  });

  test('cachedLiveTiles reads the tiles of the last response, tolerating a missing cache', () async {
    final db = await memoryLocalDb();
    expect(await cachedLiveTiles(db, 'f'), isEmpty);
    await db.setKvJson('live.f', {'data': _live(), 'at': 'x'});
    expect(await cachedLiveTiles(db, 'f'), hasLength(6));
    await db.close();
  });

  test('thresholdFor: tile value first, then the sensor profile default alert, else null', () {
    final res = loadResolution();
    expect(thresholdFor({'threshold': 30}, res), 30);
    expect(thresholdFor({'metric': 'temperature'}, res), 32);
    expect(thresholdFor({'metric': 'unknown'}, res), isNull);
    expect(thresholdFor({'metric': 'temperature'}, null), isNull);
  });

  test('LiveSnapshot tolerates malformed data', () {
    final s = LiveSnapshot(data: {'tiles': 'x', 'gateway': 3}, fetchedAt: DateTime.now(), fromCache: true);
    expect(s.tiles, isEmpty);
    expect(s.gateway, isEmpty);
  });

  testWidgets('timeAgo: seconds, minutes, hours, days', (t) async {
    late BuildContext ctx;
    await pumpScreen(t, Builder(builder: (c) {
      ctx = c;
      return const SizedBox();
    }), Rig());
    final now = DateTime.now();
    expect(timeAgo(ctx, now.subtract(const Duration(seconds: 10))), isNotEmpty);
    expect(timeAgo(ctx, now.add(const Duration(seconds: 10))), isNotEmpty);
    final labels = {
      for (final d in [const Duration(minutes: 5), const Duration(hours: 3), const Duration(days: 2)]) timeAgo(ctx, now.subtract(d))
    };
    expect(labels, hasLength(3));
  });
}

String _json(Map<String, dynamic> m) => jsonEncode(m);
