import { DATA_REGISTRY } from './data-registry';
import { EMAIL_LOG_RETENTION_DAYS, PURGE_NOTICE_EMAIL_RETENTION_MONTHS, TRIAL_GRANT_RETENTION_MONTHS } from './retention.service';

/**
 * M-3 (revue securite de la vague 3) : le registre public des traitements (GET /v1/data-registry) couvre les traitements de P1.4 et dit les
 * durees du code. Une duree changee dans retention.service.ts sans le registre fait echouer ce test.
 */
const byId = (id: string) => {
  const t = DATA_REGISTRY.find((x) => x.id === id);
  if (!t) throw new Error(`${id} absent du registre`);
  return t;
};
const text = (id: string) => JSON.stringify(byId(id));

describe('registre des traitements (M-3)', () => {
  it('identifiants uniques et continus T-01 a T-16, chaque entree complete', () => {
    expect(DATA_REGISTRY.map((t) => t.id)).toEqual(Array.from({ length: 16 }, (_, i) => `T-${String(i + 1).padStart(2, '0')}`));
    for (const t of DATA_REGISTRY) {
      for (const k of ['purpose', 'legal_basis', 'retention'] as const) expect(t[k].length).toBeGreaterThan(3);
      expect(t.data_categories.length).toBeGreaterThan(0);
      expect(t.recipients.length).toBeGreaterThan(0);
    }
  });

  it('T-01 cite l adresse e-mail, le mot de passe hache et Postmark (Etats-Unis)', () => {
    expect(byId('T-01').data_categories).toEqual(expect.arrayContaining(['adresse e-mail', expect.stringMatching(/^mot de passe hache/)]));
    expect(text('T-01')).toMatch(/Postmark \(Etats-Unis/);
  });

  it('T-07 : evenements pseudonymises (lies au compte), jamais « anonymises »', () => {
    expect(text('T-07')).toMatch(/pseudonymises/);
    expect(text('T-07')).not.toMatch(/anonymises/);
  });

  it('T-13 empreintes d essai : 24 mois apres la suppression = TRIAL_GRANT_RETENTION_MONTHS', () => {
    expect(byId('T-13').retention).toContain(`${TRIAL_GRANT_RETENTION_MONTHS} mois apres la suppression du compte`);
  });

  it('T-14 journal des e-mails : 90 jours, avis de preavis 12 mois, lien des avis de compte garde, Postmark', () => {
    const r = byId('T-14').retention;
    expect(r).toContain(`${EMAIL_LOG_RETENTION_DAYS} jours`);
    expect(r).toContain(`${PURGE_NOTICE_EMAIL_RETENTION_MONTHS} mois`);
    expect(r).toMatch(/lien au compte garde/);
    expect(text('T-14')).toMatch(/Postmark \(Etats-Unis/);
  });

  it('T-15 passes de purge et T-16 demandes d inscription (24 heures) presents', () => {
    expect(byId('T-15').purpose).toMatch(/suppression des comptes gratuits/);
    expect(byId('T-16').retention).toMatch(/^24 heures/);
    expect(text('T-16')).toMatch(/Postmark \(Etats-Unis/);
  });
});
