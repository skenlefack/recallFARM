import 'dart:convert';

import 'package:cryptography/cryptography.dart';

/// Signed entitlements tokens for the MS-01 and MS-02 tests (claims v2 of `x-entitlement-token`, contract 0.2.1).
/// [kid]: key id of the protected header (the server writes KeysService.kid).
Future<String> jws(Map<String, dynamic> payload, SimpleKeyPair pair, {String? kid}) async {
  String b(List<int> x) => base64Url.encode(x).replaceAll('=', '');
  final h = b(utf8.encode(jsonEncode({'alg': 'EdDSA', 'typ': 'JWT', if (kid != null) 'kid': kid})));
  final p = b(utf8.encode(jsonEncode(payload)));
  final sig = await Ed25519().sign(ascii.encode('$h.$p'), keyPair: pair);
  return '$h.$p.${b(sig.bytes)}';
}

String iso(DateTime t) => t.toUtc().toIso8601String();
int secs(DateTime t) => t.millisecondsSinceEpoch ~/ 1000;

Map<String, dynamic> grant({
  String kind = 'paye',
  String plan = 'pro',
  int rank = 1,
  String state = 'en_cours',
  DateTime? expires,
  DateTime? grace,
  List<String> features = const ['genealogie', 'certificat_qr'],
  Map<String, int> quotas = const {'farms': 3, 'sms_per_month': 50},
}) =>
    {
      'kind': kind,
      'plan': plan,
      'rank': rank,
      'state': state,
      'expires_at': expires == null ? null : iso(expires),
      'grace_until': grace == null ? null : iso(grace),
      'features': features,
      'quotas': quotas,
    };

/// Claims v2 as documented by `x-entitlement-token` (contract 0.2.1).
Map<String, dynamic> claimsV2({
  required List<Map<String, dynamic>> grants,
  List<int> account = const [0],
  List<Map<String, dynamic>> farms = const [],
  List<String> allowed = const ['rappel_fait'],
  Map<String, dynamic>? trial,
  DateTime? exp,
  DateTime? serverTime,
  String? enforcement = 'on',
}) {
  final now = DateTime.now().toUtc();
  return {
    'v': '2',
    'sub': 'u1',
    'iat': secs(now),
    'exp': secs(exp ?? now.add(const Duration(days: 30))),
    'plan': 'indicatif',
    'features': ['indicatif'],
    'status': 'indicatif',
    'grants': grants,
    'account': account,
    'farms': farms,
    'allowed_actions': allowed,
    'trial': trial,
    'server_time': iso(serverTime ?? now),
    if (enforcement != null) 'enforcement': enforcement,
  };
}

