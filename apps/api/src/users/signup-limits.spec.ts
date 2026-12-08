import { KvService } from '../common/kv.service';
import { DEFAULT_EXEMPT_DOMAINS, exemptDomains, SignupLimits } from './signup-limits';

/** Compteurs en memoire (meme contrat que KvService.hit) ; `hits` garde les cles touchees. */
class FakeKv {
  readonly counts = new Map<string, number>();
  async get(key: string): Promise<string | null> {
    return this.counts.has(key) ? String(this.counts.get(key)) : null;
  }
  async hit(key: string): Promise<{ count: number; ttlMs: number }> {
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return { count, ttlMs: 120_000 };
  }
}

const keys = { phone: '+237600001123', range: '+237600001', email: 'awa@exemple-ferme.cm' };

function limits(): { kv: FakeKv; l: SignupLimits } {
  const kv = new FakeKv();
  return { kv, l: new SignupLimits(kv as unknown as KvService) };
}

/** SEC-01, ADR-018 : SIG-L01 a L11, issues par limite (contrat x-register-rate-limits.outcomes). */
describe('SignupLimits.takeIdentifier (SIG-L01 a L07 : 202 silencieux)', () => {
  it('passe tant que chaque compteur est sous sa limite, puis refuse sans lever (le 202 reste identique)', async () => {
    const { l } = limits();
    for (let i = 0; i < 3; i++) expect(await l.takeIdentifier(keys, false)).toBe(true); // SIG-L01 : 3 / 15 min par numero
    expect(await l.takeIdentifier(keys, false)).toBe(false);
  });

  it('chaque limite par identifiant est independante : l adresse (L05) bloque meme avec un autre numero', async () => {
    const { l } = limits();
    for (let i = 0; i < 3; i++) await l.takeIdentifier({ ...keys, phone: `+23760000${i}999`, range: `+23760000${i}` }, false);
    expect(await l.takeIdentifier({ phone: '+237699999999', range: '+237699999', email: keys.email }, false)).toBe(false);
  });

  it('tous les compteurs sont touches a chaque appel, meme au-dela (meme travail dans tous les cas)', async () => {
    const { kv, l } = limits();
    await l.takeIdentifier(keys, false);
    expect(kv.counts.size).toBe(7); // numero x2, tranche x2, adresse x2, domaine
    await l.takeIdentifier(keys, true);
    expect(kv.counts.size).toBe(8); // grand fournisseur : cle leurre du domaine (+1), meme nombre d appels
  });

  it('les cles sont hachees : jamais un numero ou une adresse en clair', async () => {
    const { kv, l } = limits();
    await l.takeIdentifier(keys, false);
    for (const k of kv.counts.keys()) {
      expect(k).not.toContain('237600001');
      expect(k).not.toContain('exemple-ferme');
    }
  });

  it('limite par domaine (SIG-L07 : 20 / h) sauf grands fournisseurs', async () => {
    const { l } = limits();
    let ok = 0;
    for (let i = 0; i < 25; i++) if (await l.takeIdentifier({ phone: `+2376${String(i).padStart(5, '0')}111`, range: `+2376${String(i).padStart(5, '0')}`, email: `u${i}@petit-domaine.cm` }, false)) ok++;
    expect(ok).toBe(20);
    const exempt = limits();
    let okExempt = 0;
    for (let i = 0; i < 25; i++) if (await exempt.l.takeIdentifier({ phone: `+2376${String(i).padStart(5, '0')}111`, range: `+2376${String(i).padStart(5, '0')}`, email: `u${i}@gmail.com` }, true)) okExempt++;
    expect(okExempt).toBe(25);
  });
});

describe('SignupLimits.assertSource (SIG-L08 a L11 : 429)', () => {
  it('10 / h par adresse IP puis 429 SIGNUP-RATE avec retry_after_s', async () => {
    const { l } = limits();
    for (let i = 0; i < 10; i++) await l.assertSource('198.51.100.7');
    await expect(l.assertSource('198.51.100.7')).rejects.toMatchObject({ response: { error: { code: 'RATE_LIMITED', details: { rule: 'SIGNUP-RATE', retry_after_s: 120 } } } });
  });

  it('60 / h par prefixe /24 : dix adresses d un meme prefixe comptent ensemble', async () => {
    const { l } = limits();
    let refused = 0;
    for (let i = 0; i < 70; i++) {
      try {
        await l.assertSource(`198.51.100.${i + 1}`);
      } catch (e) {
        expect(e).toMatchObject({ response: { error: { code: 'RATE_LIMITED', details: { rule: 'SIGNUP-RATE', retry_after_s: 120 } } } });
        refused++;
      }
    }
    expect(refused).toBe(10);
  });

  it('IPv6 : un /64 est une adresse ; sans IP lisible, aucune limite par source', async () => {
    const { kv, l } = limits();
    for (let i = 0; i < 10; i++) await l.assertSource(`2001:db8:1:2:${i}::1`);
    await expect(l.assertSource('2001:db8:1:2:ffff::1')).rejects.toBeDefined();
    const none = limits();
    await none.l.assertSource(undefined);
    await none.l.assertSource('pas une ip');
    expect(none.kv.counts.size).toBe(0);
    expect(kv.counts.size).toBeGreaterThan(0);
  });
});

describe('SignupLimits.takeEmail (renvois : SIG-L05, L06)', () => {
  it('3 / 15 min par adresse, la cle est celle de register', async () => {
    const { kv, l } = limits();
    await l.takeIdentifier(keys, false); // register : 1
    expect(await l.takeEmail(keys.email)).toBe(true); // 2
    expect(await l.takeEmail(keys.email)).toBe(true); // 3
    expect(await l.takeEmail(keys.email)).toBe(false);
    expect(kv.counts.size).toBe(7); // les renvois comptent sur les compteurs d adresse de register : aucune cle nouvelle
  });
});

describe('SignupLimits.touchEmail', () => {
  it('ne compte pas : les compteurs d adresse gardent leur valeur', async () => {
    const { kv, l } = limits();
    await l.takeEmail(keys.email);
    const before = [...kv.counts.values()];
    await l.touchEmail(keys.email);
    expect([...kv.counts.values()]).toEqual(before);
  });
});

describe('exemptDomains', () => {
  it('liste par defaut des grands fournisseurs, ou SIGNUP_EMAIL_DOMAIN_EXEMPT', () => {
    expect([...exemptDomains({})]).toEqual([...DEFAULT_EXEMPT_DOMAINS]);
    expect([...exemptDomains({ SIGNUP_EMAIL_DOMAIN_EXEMPT: ' Gmail.com, ,exemple.cm ' })]).toEqual(['gmail.com', 'exemple.cm']);
    expect(exemptDomains({ SIGNUP_EMAIL_DOMAIN_EXEMPT: '' }).size).toBe(0);
  });
});
