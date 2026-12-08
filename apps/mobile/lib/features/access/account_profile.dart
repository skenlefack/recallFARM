import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_client.dart';
import '../../core/data/providers.dart';

/// Account fields of `GET /v1/me` the access screens need (auth-mot-de-passe 0.2.0, `x-changes-to-existing`):
/// password set, proven number, proven address, address. Read online when a screen needs them; null offline or on
/// error (unknown: the screens then never claim anything). To be replaced by the getters of `AppSession` when the
/// socle exposes them (docs/plan/requests.md, mobile-ecrans -> mobile-socle, 2026-12-08).
class AccountProfile {
  const AccountProfile({this.hasPassword, this.phoneVerified, this.emailVerified, this.email});

  final bool? hasPassword;
  final bool? phoneVerified;
  final bool? emailVerified;
  final String? email;

  /// Neither the number nor the address is proven (both known false): the trial cannot start (ME-03).
  bool get noProvenIdentifier => phoneVerified == false && emailVerified == false;

  static AccountProfile fromMe(Map<String, dynamic> me) {
    final user = me['user'] is Map ? Map<String, dynamic>.from(me['user'] as Map) : me;
    bool? flag(String k) => user[k] is bool ? user[k] as bool : (me[k] is bool ? me[k] as bool : null);
    final email = user['email'] ?? me['email'];
    return AccountProfile(
      hasPassword: flag('has_password'),
      phoneVerified: flag('phone_verified'),
      emailVerified: flag('email_verified'),
      email: email is String && email.isNotEmpty ? email : null,
    );
  }
}

/// `GET /v1/me` read once per screen visit, online only (an offline phone does not call).
final accountProfileProvider = FutureProvider.autoDispose<AccountProfile?>((ref) async {
  // Keyed on the account (revue N-B1): another account signed in on this phone never sees the cached profile.
  ref.watch(sessionProvider.select((s) => s.userId));
  final authenticated = ref.watch(sessionProvider.select((s) => s.isAuthenticated));
  if (!ref.watch(connectivityProvider.select((c) => c.online))) return null;
  // Kept 10 minutes after the last screen (revue C4): one `GET /me` per visit, not one per rebuild.
  final link = ref.keepAlive();
  final timer = Timer(const Duration(minutes: 10), link.close);
  ref.onDispose(timer.cancel);
  if (!authenticated) return null;
  try {
    return AccountProfile.fromMe(await ref.read(apiClientProvider).get('/me'));
  } on ApiException {
    return null;
  }
});
