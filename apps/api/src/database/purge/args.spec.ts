import { parsePurgeArgs } from './args';

const ENV = { TRIAL_GO_LIVE_AT: '2026-12-15T08:00:00Z', SIGNUP_CUTOVER_AT: '2026-12-10T08:00:00Z' };

describe('accounts:purge-decouverte, ligne de commande (vague 3 : essai a blanc seulement)', () => {
  it('essai a blanc par defaut, dates lues de l environnement', () => {
    const c = parsePurgeArgs([], ENV);
    expect(c).toEqual({ kind: 'dry-run', goLiveAt: new Date('2026-12-15T08:00:00Z'), cutoverAt: new Date('2026-12-10T08:00:00Z'), json: false });
  });

  it('--go-live-at remplace la variable, --json', () => {
    const c = parsePurgeArgs(['--go-live-at=2027-01-01T00:00:00Z', '--json'], {});
    expect(c).toMatchObject({ kind: 'dry-run', goLiveAt: new Date('2027-01-01T00:00:00Z'), cutoverAt: null, json: true });
  });

  it.each(['--execute', '--restore', '--notice', '--preavis'])('%s est refuse avec un message, jamais lance', (flag) => {
    const c = parsePurgeArgs([flag], ENV);
    expect(c.kind).toBe('refused');
    expect((c as { message: string }).message).toContain('Rien n\'a ete ecrit');
  });

  it('--execute avec accord et sauvegarde est refuse quand meme (vague 4)', () => {
    const c = parsePurgeArgs(['--execute', '--po-approval=REF-1', '--backup-label=20261201-F'], ENV);
    expect(c).toMatchObject({ kind: 'refused' });
  });

  it('une option propre au mode refuse n est jamais ignoree', () => {
    for (const o of ['--po-approval=REF-1', '--backup-label=x', '--from-instance=postgres://x', '--run=1', '--account=2', '--operator=3']) {
      expect(parsePurgeArgs([o], ENV)).toMatchObject({ kind: 'refused' });
    }
  });

  it('date de mise en ligne absente ou illisible, option inconnue : usage', () => {
    expect(parsePurgeArgs([], {})).toMatchObject({ kind: 'usage' });
    expect(parsePurgeArgs(['--go-live-at=demain'], {})).toMatchObject({ kind: 'usage' });
    expect(parsePurgeArgs(['--vite'], ENV)).toMatchObject({ kind: 'usage' });
  });
});
