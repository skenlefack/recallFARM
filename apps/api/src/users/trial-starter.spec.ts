/**
 * guardedTrial (f-d, revue mineure 1) : l'essai ne fait jamais echouer l'appelant (SAVEPOINT, rend null) ; le poivre absent et l'indisponibilite sont des
 * echecs attendus, toute autre erreur est journalisee comme INATTENDUE avec sa pile ; chaque echec est compte (onFailure).
 */
import type { EntityManager } from 'typeorm';
import { guardedTrial, trialFailureKind } from './trial-starter';

const manager = () => {
  const sql: string[] = [];
  return { em: { query: jest.fn(async (q: string) => sql.push(q)) } as unknown as EntityManager, sql };
};
const logger = () => ({ error: jest.fn() });

describe('trialFailureKind', () => {
  it('poivre absent (message de TrialService), base indisponible, le reste', () => {
    expect(trialFailureKind(new Error('startTrial : TRIAL_HASH_PEPPER absent ou invalide'))).toBe('pepper');
    expect(trialFailureKind(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe('unavailable');
    expect(trialFailureKind(Object.assign(new Error('relation absente'), { code: '42P01' }))).toBe('unexpected');
    expect(trialFailureKind('pas une erreur')).toBe('unexpected');
  });
});

describe('guardedTrial', () => {
  it('succes : SAVEPOINT puis RELEASE, resultat rendu, aucun echec compte', async () => {
    const { em, sql } = manager();
    const onFailure = jest.fn();
    expect(await guardedTrial(em, logger(), 'startTrial', async () => 'ok', onFailure)).toBe('ok');
    expect(sql).toEqual(['SAVEPOINT rf_trial', 'RELEASE SAVEPOINT rf_trial']);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('poivre absent : ROLLBACK TO SAVEPOINT, null (compte cree sans essai), journal sans pile, compte pepper', async () => {
    const { em, sql } = manager();
    const log = logger();
    const onFailure = jest.fn();
    expect(await guardedTrial(em, log, 'startTrial', async () => { throw new Error('TRIAL_HASH_PEPPER absent'); }, onFailure)).toBeNull();
    expect(sql).toEqual(['SAVEPOINT rf_trial', 'ROLLBACK TO SAVEPOINT rf_trial']);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('(pepper)'));
    expect(onFailure).toHaveBeenCalledWith('pepper');
  });

  it('erreur inattendue : jamais levee (f-d), journalisee comme INATTENDUE avec sa pile, comptee unexpected', async () => {
    const { em } = manager();
    const log = logger();
    const onFailure = jest.fn();
    const bug = new TypeError('cannot read properties of undefined');
    expect(await guardedTrial(em, log, 'recordProof', async () => { throw bug; }, onFailure)).toBeNull();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('ERREUR INATTENDUE'), bug.stack);
    expect(onFailure).toHaveBeenCalledWith('unexpected');
  });

  it('sans onFailure : meme comportement', async () => {
    const { em } = manager();
    expect(await guardedTrial(em, logger(), 'startTrial', async () => { throw Object.assign(new Error('perdu'), { code: '08006' }); })).toBeNull();
  });
});
