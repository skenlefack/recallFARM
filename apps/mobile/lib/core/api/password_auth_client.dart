import '../config/app_config.dart';
import '../entitlements/entitlements.dart';
import '../params/params_repository.dart';
import '../session/session.dart';
import '../sync/connectivity_service.dart';
import 'api_client.dart';
import 'token_store.dart';

/// Password sign-in for the phone (D-13 phase 3, MOB-MDP-01, socle side ; contract
/// docs/contracts/auth-mot-de-passe.openapi.json 0.2.0, BE-MDP-08a for `DELETE /v1/me {password}`).
///
/// - [PasswordAuthClient.login]: identifier (E.164 number or e-mail) + password. « Login sans oracle »: EVERY 401 is
///   [AuthInvalidCredentials], one text for the screen (`auth_login_invalid`), whatever the server said.
/// - [PasswordAuthClient.createPassword]: « Creer mon mot de passe » after a code sign-in (no current password,
///   session younger than 15 min) or change it (current password).
/// - [PasswordAuthClient.addEmail]: « Ajouter mon adresse » (a link is sent; the address is kept only after the click).
/// - [PasswordAuthClient.deleteAccount]: account deletion with the password (EF-CON-04) or the SMS code.
/// - [PasswordAuthClient.forgotPasswordUri]: « Mot de passe oublie » opens the web page (no route on the phone).
/// All online only: none of these is queued (credentials are never written to the outbox).

/// Outcome of an account call; each method documents the cases it can return.
sealed class AuthResult {
  const AuthResult();
}

/// Done. [data] = body of the answer (login: `AuthTokensView.user`; delete: the request created).
final class AuthOk extends AuthResult {
  const AuthOk([this.data = const {}]);
  final Map<String, dynamic> data;
}

/// Login: any 401 (unknown account, wrong password, account without password, pending sign-up). One text only.
final class AuthInvalidCredentials extends AuthResult {
  const AuthInvalidCredentials();
}

/// Login: right password but neither the address nor the number is proven (403 AUTH-EMAIL-UNVERIFIED).
final class AuthUnconfirmed extends AuthResult {
  const AuthUnconfirmed();
}

/// Login: right password, account suspended or closed (403 AUTH-ACCOUNT-INACTIVE).
final class AuthInactive extends AuthResult {
  const AuthInactive();
}

/// Current password wrong (403 AUTH-CURRENT-PASSWORD): the session stays valid.
final class AuthCurrentPasswordWrong extends AuthResult {
  const AuthCurrentPasswordWrong();
}

/// First password without the old one: the session must come from a sign-in of less than 15 min
/// (403 AUTH-REAUTH-REQUIRED): sign in again with a code, then retry.
final class AuthReauthRequired extends AuthResult {
  const AuthReauthRequired();
}

/// A current password was given but the account has none (422 AUTH-NO-PASSWORD).
final class AuthNoPassword extends AuthResult {
  const AuthNoPassword();
}

/// New password refused by the policy (422 AUTH-PASSWORD-POLICY): [reason] `too_short`, `too_long`, `too_common`,
/// `contains_identifier`.
final class AuthPasswordPolicy extends AuthResult {
  const AuthPasswordPolicy(this.reason);
  final String reason;
}

/// Form refused (checked locally before any call, or 422 VALIDATION_ERROR): [fields] = field -> message or key.
final class AuthInvalidInput extends AuthResult {
  const AuthInvalidInput(this.fields);
  final Map<String, String> fields;
}

/// 429 (AUTH-RATE, AUTH-BUSY): [retryAfter] from `details.retry_after_s` or `Retry-After`.
final class AuthRateLimited extends AuthResult {
  const AuthRateLimited(this.retryAfter);
  final Duration? retryAfter;
}

/// No network: nothing was sent.
final class AuthNeedsNetwork extends AuthResult {
  const AuthNeedsNetwork();
}

/// Anything else (500, unexpected answer).
final class AuthFailed extends AuthResult {
  const AuthFailed(this.error);
  final ApiException error;
}

/// Client of the password routes. Tokens go to the existing secure [TokenStore] only.
class PasswordAuthClient {
  PasswordAuthClient({
    required ApiClient api,
    required TokenStore tokens,
    required AppSession session,
    required EntitlementsService entitlements,
    required ConnectivityService connectivity,
    ParamsRepository? params,
    String? webBaseUrl,
  })  : _api = api,
        _tokens = tokens,
        _session = session,
        _entitlements = entitlements,
        _connectivity = connectivity,
        _params = params,
        _webBaseUrl = webBaseUrl ?? AppConfig.publicWebUrl;

  final ApiClient _api;
  final TokenStore _tokens;
  final AppSession _session;
  final EntitlementsService _entitlements;
  final ConnectivityService _connectivity;
  final ParamsRepository? _params;
  final String _webBaseUrl;

  /// `POST /v1/auth/login`. On success: tokens saved, session signed in, profile and rights applied; returns
  /// [AuthOk] with the user. Other results: [AuthInvalidCredentials] (any 401), [AuthUnconfirmed], [AuthInactive],
  /// [AuthInvalidInput] (identifier not E.164 nor an address, empty password), [AuthRateLimited], [AuthNeedsNetwork],
  /// [AuthFailed].
  Future<AuthResult> login({required String identifier, required String password}) => _todo();

  /// `POST /v1/me/password`: « Creer mon mot de passe » ([currentPassword] null, account created by code) or change it.
  /// The answer carries a new token pair (other sessions closed), saved here. Results: [AuthOk], [AuthPasswordPolicy],
  /// [AuthCurrentPasswordWrong], [AuthReauthRequired], [AuthNoPassword], [AuthInvalidInput], [AuthRateLimited],
  /// [AuthNeedsNetwork], [AuthFailed].
  Future<AuthResult> createPassword({required String newPassword, String? currentPassword}) => _todo();

  /// `POST /v1/me/email` (202 always the same): a link is sent to [email]; [currentPassword] required when the account
  /// has a password. Results: [AuthOk], [AuthCurrentPasswordWrong], [AuthNoPassword], [AuthInvalidInput],
  /// [AuthRateLimited], [AuthNeedsNetwork], [AuthFailed].
  Future<AuthResult> addEmail({required String email, String? currentPassword}) => _todo();

  /// `DELETE /v1/me` with `{ password }` (account with a password, BE-MDP-08a) or `{ otp_code }` (202: deletion
  /// scheduled, cancellable). Results: [AuthOk], [AuthCurrentPasswordWrong], [AuthInvalidInput], [AuthRateLimited],
  /// [AuthNeedsNetwork], [AuthFailed].
  Future<AuthResult> deleteAccount({String? password, String? otpCode}) => _todo();

  /// Web page « Mot de passe oublie » (`{PUBLIC_WEB_URL}/mot-de-passe-oublie`), opened with url_launcher by the screen.
  Uri get forgotPasswordUri => Uri.parse('$_webBaseUrl/mot-de-passe-oublie');

  Future<AuthResult> _todo() =>
      throw UnimplementedError('MOB-MDP-01: implementation in the next commits '
          '($_api $_tokens $_session $_entitlements $_connectivity $_params)');
}
