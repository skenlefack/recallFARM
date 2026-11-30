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
    await done.future.timeout(const Duration(seconds: 60));
    sw.stop();
    // The echo streams back while the upload goes on: last byte = handshake 100 ms + 1.0 s up
    // + 50 ms + last 1460-byte piece down (15 ms) + 50 ms = 1.215 s at least.
    expect(sw.elapsedMilliseconds, greaterThanOrEqualTo(1200));
    // Upper bound: only a hang detector (loaded CI machines, review v11 m8).
    expect(sw.elapsedMilliseconds, lessThan(60000));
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
    expect(() => LinkProfile.byName('autre'), throwsArgumentError, reason: 'no silent fallback');
  });

  test('modelled TLS: a new connection pays 1 + 2 RTT and 4.6 kB of handshake before its first byte', () async {
    const profile = LinkProfile(
        name: 't', upKbps: 0, downKbps: 0, oneWayMs: 50, tlsRtts: 2, tlsUpBytes: 600, tlsDownBytes: 4000);
    final proxy = ThrottleProxy(upstreamHost: '127.0.0.1', upstreamPort: echo.port, profile: profile);
    await proxy.start();
    final sw = Stopwatch()..start();
    final socket = await Socket.connect('127.0.0.1', proxy.port);
    final done = Completer<void>();
    socket.listen((_) {
      if (!done.isCompleted) done.complete();
    });
    socket.add([1, 2, 3]);
    await done.future.timeout(const Duration(seconds: 60));
    sw.stop();
    // TCP 100 ms + TLS 2 x 100 ms + request 50 ms + echo 50 ms
    expect(sw.elapsedMilliseconds, greaterThanOrEqualTo(400));
    expect(proxy.counters.up, 603);
    expect(proxy.counters.down, greaterThanOrEqualTo(4064));
    socket.destroy();
    await proxy.close();
  });

  test('upstream closed while bytes are queued: the pipe stops and the proxy keeps serving', () async {
    const profile = LinkProfile(name: 't', upKbps: 8, downKbps: 8, oneWayMs: 10);
    final sink = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    sink.listen((s) => s.destroy()); // closes at once
    final proxy = ThrottleProxy(upstreamHost: '127.0.0.1', upstreamPort: sink.port, profile: profile);
    await proxy.start();
    final first = await Socket.connect('127.0.0.1', proxy.port);
    first.add(List.filled(3000, 7)); // 3 s of queue at 8 kbit/s
    final firstDone = Completer<void>();
    first.listen((_) {}, onDone: firstDone.complete, onError: (_) => firstDone.complete());
    await Future<void>.delayed(const Duration(milliseconds: 300));
    first.destroy();
    // a second connection is still accepted (the proxy did not hang)
    final second = await Socket.connect('127.0.0.1', proxy.port);
    expect(proxy.counters.connections, 2);
    second.destroy();
    await proxy.close();
    await sink.close();
  });
}
