import 'dart:async';
import 'dart:collection';
import 'dart:io';
import 'dart:typed_data';

/// A 2G link profile: serialisation rate per direction and one-way latency.
///
/// [edge] uses the historical Android emulator EDGE rates (118.4 kbit/s up,
/// 236.8 kbit/s down, close to what EDGE gives in the field) with a 200 ms
/// one-way delay (RTT 400 ms, top of the emulator `delay edge` range of 80-400 ms).
/// The current emulator announces 473.6 kbit/s both ways for `speed edge` (and
/// was measured not to throttle at all on API 36): this profile is stricter.
/// [gprs]: 40/80 kbit/s, RTT 600 ms.
class LinkProfile {
  const LinkProfile({required this.name, required this.upKbps, required this.downKbps, required this.oneWayMs});

  final String name;
  final double upKbps;
  final double downKbps;
  final int oneWayMs;

  static const edge = LinkProfile(name: 'edge', upKbps: 118.4, downKbps: 236.8, oneWayMs: 200);
  static const gprs = LinkProfile(name: 'gprs', upKbps: 40, downKbps: 80, oneWayMs: 300);
  static const none = LinkProfile(name: 'none', upKbps: 0, downKbps: 0, oneWayMs: 0);

  static LinkProfile byName(String name) => switch (name) {
        'gprs' => gprs,
        'none' => none,
        _ => edge,
      };

  /// Seconds to serialise [bytes] upstream (0 = unlimited).
  double upSeconds(int bytes) => upKbps <= 0 ? 0 : bytes * 8 / (upKbps * 1000);
  double downSeconds(int bytes) => downKbps <= 0 ? 0 : bytes * 8 / (downKbps * 1000);

  @override
  String toString() => '$name(up ${upKbps}kbit/s, down ${downKbps}kbit/s, RTT ${oneWayMs * 2} ms)';
}

/// One direction of the radio link, shared by every TCP connection (a phone has
/// one radio): bytes are serialised one after the other at [kbps], then arrive
/// [oneWay] later.
class _Link {
  _Link(this.kbps, this.oneWay);
  final double kbps;
  final Duration oneWay;
  DateTime _freeAt = DateTime.fromMillisecondsSinceEpoch(0);
  int bytes = 0;

  /// Arrival time of a piece of [n] bytes handed to the link [notBefore].
  DateTime schedule(int n, DateTime notBefore) {
    bytes += n;
    final start = notBefore.isAfter(_freeAt) ? notBefore : _freeAt;
    final serialise = kbps <= 0 ? Duration.zero : Duration(microseconds: (n * 8 * 1e6 / (kbps * 1000)).round());
    _freeAt = start.add(serialise);
    return _freeAt.add(oneWay);
  }
}

/// Byte counters of the proxy (on the wire: headers and compressed bodies).
class ProxyCounters {
  const ProxyCounters(this.up, this.down, this.connections);
  final int up;
  final int down;
  final int connections;
  ProxyCounters operator -(ProxyCounters o) => ProxyCounters(up - o.up, down - o.down, connections - o.connections);
  @override
  String toString() => 'up=${up}B down=${down}B conns=$connections';
}

/// TCP proxy simulating a 2G link between the app and the API (bench only,
/// never shipped): every byte is delayed by the link rate and latency of its
/// direction; a new connection pays one RTT (TCP handshake) before its first
/// byte. Deterministic and repeatable, unlike the emulator throttling.
class ThrottleProxy {
  ThrottleProxy({required this.upstreamHost, required this.upstreamPort, this.profile = LinkProfile.edge})
      : _up = _Link(profile.upKbps, Duration(milliseconds: profile.oneWayMs)),
        _down = _Link(profile.downKbps, Duration(milliseconds: profile.oneWayMs));

  final String upstreamHost;
  final int upstreamPort;
  final LinkProfile profile;
  final _Link _up;
  final _Link _down;
  ServerSocket? _server;
  int _connections = 0;
  final _sockets = <Socket>[];

  /// Bytes on the radio (MTU-sized pieces keep the shared link fair).
  static const int _mtu = 1460;

  DateTime? _lastUpDelivered;
  bool _awaitingFirstDown = false;
  int _serverMs = 0;

  /// Server time of the last exchange: from the last request byte delivered to
  /// the API to the first response byte received from it (no radio involved).
  int get lastServerMs => _serverMs;

  /// Marks the start of a request (requests are sequential in the sync engine).
  void beginExchange() {
    _awaitingFirstDown = true;
    _serverMs = 0;
  }

  int get port => _server!.port;
  ProxyCounters get counters => ProxyCounters(_up.bytes, _down.bytes, _connections);

  Future<int> start() async {
    _server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    _server!.listen(_accept);
    return port;
  }

  Future<void> close() async {
    await _server?.close();
    for (final s in _sockets) {
      s.destroy();
    }
  }

  Future<void> _accept(Socket client) async {
    _connections++;
    final Socket upstream;
    try {
      upstream = await Socket.connect(upstreamHost, upstreamPort);
    } catch (_) {
      client.destroy();
      return;
    }
    _sockets
      ..add(client)
      ..add(upstream);
    client.setOption(SocketOption.tcpNoDelay, true);
    upstream.setOption(SocketOption.tcpNoDelay, true);
    // TCP handshake over the radio: the first request byte leaves one RTT later.
    final handshake = DateTime.now().add(Duration(milliseconds: profile.oneWayMs * 2));
    _pipe(client, upstream, _up, notBefore: handshake, onWritten: () => _lastUpDelivered = DateTime.now());
    _pipe(upstream, client, _down, onReceived: () {
      final last = _lastUpDelivered;
      if (_awaitingFirstDown && last != null) {
        _serverMs = DateTime.now().difference(last).inMilliseconds;
        _awaitingFirstDown = false;
      }
    });
  }

  void _pipe(Socket from, Socket to, _Link link,
      {DateTime? notBefore, void Function()? onWritten, void Function()? onReceived}) {
    final queue = Queue<(DateTime, Uint8List)>();
    var draining = false;
    var closed = false;

    Future<void> drain() async {
      if (draining) return;
      draining = true;
      while (queue.isNotEmpty) {
        final (at, bytes) = queue.removeFirst();
        final wait = at.difference(DateTime.now());
        if (wait > Duration.zero) await Future<void>.delayed(wait);
        try {
          to.add(bytes);
          onWritten?.call();
        } catch (_) {
          return;
        }
      }
      draining = false;
      if (closed) {
        try {
          await to.flush();
          await to.close();
        } catch (_) {}
      }
    }

    from.listen(
      (data) {
        onReceived?.call();
        for (var i = 0; i < data.length; i += _mtu) {
          final piece = Uint8List.sublistView(data, i, i + _mtu > data.length ? data.length : i + _mtu);
          final now = DateTime.now();
          final start = notBefore != null && notBefore.isAfter(now) ? notBefore : now;
          queue.add((link.schedule(piece.length, start), Uint8List.fromList(piece)));
        }
        unawaited(drain());
      },
      onDone: () {
        closed = true;
        unawaited(drain());
      },
      onError: (_) => to.destroy(),
      cancelOnError: true,
    );
  }
}
