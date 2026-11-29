import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';

import '../../../integration_test/support/throttle_proxy.dart';

/// The 2G link of the bench (P0.1) : never faster than its rate and latency, bytes
/// intact and in order, counted on the wire. Lower bounds are exact (the proxy waits
/// at least that long); upper bounds are loose (loaded CI machines).
void main() {
  late ServerSocket echo;

  setUp(() async {
    echo = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    echo.listen((s) => s.listen(s.add, onDone: s.close));
  });
  tearDown(() => echo.close());

  test('10 kB up at 80 kbit/s, down at 800 kbit/s, 50 ms one way: >= 1.2 s, bytes intact', () async {
    const profile = LinkProfile(name: 't', upKbps: 80, downKbps: 800, oneWayMs: 50);
    final proxy = ThrottleProxy(upstreamHost: '127.0.0.1', upstreamPort: echo.port, profile: profile);
    await proxy.start();
    final sent = Uint8List.fromList(List.generate(10000, (i) => i % 251));
    final sw = Stopwatch()..start();
    final socket = await Socket.connect('127.0.0.1', proxy.port);
    final received = BytesBuilder();
    final done = Completer<void>();
    socket.listen((d) {
      received.add(d);
      if (received.length >= sent.length && !done.isCompleted) done.complete();
    });
    socket.add(sent);
    await done.future.timeout(const Duration(seconds: 20));
    sw.stop();
    // The echo streams back while the upload goes on: last byte = handshake 100 ms + 1.0 s up
    // + 50 ms + last 1460-byte piece down (15 ms) + 50 ms = 1.215 s at least.
    expect(sw.elapsedMilliseconds, greaterThanOrEqualTo(1200));
    expect(sw.elapsedMilliseconds, lessThan(6000));
    expect(received.takeBytes(), sent);
    expect(proxy.counters.up, 10000);
    expect(proxy.counters.down, 10000);
    expect(proxy.counters.connections, 1);
    expect(profile.upSeconds(10000), closeTo(1.0, 1e-9));
    expect(profile.downSeconds(10000), closeTo(0.1, 1e-9));
    socket.destroy();
    await proxy.close();
  });

  test('profiles: edge and gprs rates, none is unlimited', () {
    expect(LinkProfile.byName('edge').upKbps, 118.4);
    expect(LinkProfile.byName('edge').oneWayMs * 2, 400);
    expect(LinkProfile.byName('gprs').downKbps, 80);
    expect(LinkProfile.byName('none').upSeconds(1 << 20), 0);
    expect(LinkProfile.byName('autre').name, 'edge', reason: 'default profile');
  });
}
