/**
 * Les e2e se connectent des dizaines de fois depuis la meme adresse (127.0.0.1) : les plafonds par IP et par prefixe de
 * POST /auth/otp/request (SEC-01 C01, SIG-L08 a L11) sont releves ici (100 000), sauf si le test les fixe lui-meme
 * (otp-budget.e2e-spec.ts fixe les siens, bas, pour prouver le comportement). Les valeurs par defaut de production sont verifiees
 * par les tests unitaires (otp-abuse.spec.ts).
 */
const RAISED: Record<string, string> = {
  OTP_REQ_PER_IP_1H: '100000',
  OTP_REQ_PER_IP_24H: '100000',
  OTP_REQ_PER_PREFIX_1H: '100000',
  OTP_REQ_PER_PREFIX_24H: '100000',
};
for (const [k, v] of Object.entries(RAISED)) if (process.env[k] === undefined) process.env[k] = v;
