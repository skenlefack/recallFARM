/**
 * Certificat TLS de test fabrique en DER avec node:crypto (aucune dependance, aucun PEM dans le depot), pour les e2e de la
 * garde de sortie (S-03). Copie de l'outil de src/common/security/egress-guard.spec.ts.
 */
import { generateKeyPairSync, randomBytes, sign as edSign } from 'node:crypto';

// ---------- Certificat de test fabrique en DER avec node:crypto (aucune dependance, aucun PEM dans le depot) ----------
function derLen(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  const b: number[] = [];
  for (let x = n; x > 0; x >>= 8) b.unshift(x & 255);
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (t: number, ...c: Buffer[]) => {
  const v = Buffer.concat(c);
  return Buffer.concat([Buffer.from([t]), derLen(v.length), v]);
};
const seq = (...c: Buffer[]) => tlv(0x30, ...c);
function oid(s: string): Buffer {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (const x of p.slice(2)) {
    const st = [x & 127];
    for (let y = x >> 7; y > 0; y >>= 7) st.unshift((y & 127) | 128);
    out.push(...st);
  }
  return tlv(0x06, Buffer.from(out));
}
const utcTime = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));

export function testCert(dns: string): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(dns)))));
  const alg = seq(oid('1.2.840.10045.4.3.2'));
  const now = Date.now();
  const san = seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(dns)))));
  const serial = randomBytes(8);
  serial[0] = 0x11;
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    alg,
    name,
    seq(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(san)),
  );
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), edSign('sha256', tbs, privateKey)])));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}
