/**
 * BB-08 (fragment inscription-essai 0.5.0, CurrentSubscriptionV2View.country): GET /v1/subscriptions/current gives the country of the PAYER account
 * (users.country or organisations.country), so the web reads the plans of that country (GET /v1/plans?country=) instead of a country written in its code.
 */
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
let s: SecStack;

beforeAll(async () => {
  s = await bootSecStack();
}, 180_000);
afterAll(async () => {
  await s?.close();
});

const current = async (token: { token: string; id: string }, query = '') => {
  const r = await s.http.get(`/v1/subscriptions/current${query}`).set(as(token));
  expect(r.status).toBe(200);
  expect(fragment.errors(r.body, 'CurrentSubscriptionV2View')).toEqual([]);
  return r.body;
};

describe('GET /v1/subscriptions/current: country of the payer (BB-08)', () => {
  it('an account: users.country, whatever the deployment country', async () => {
    const w = await s.login('+237691310001');
    expect((await current(w)).country).toBe('CM');
    await s.db.query(`UPDATE users SET country = 'SN' WHERE id = $1`, [w.id]);
    expect(await current(w)).toMatchObject({ account_type: 'user', account_id: w.id, country: 'SN' });
  });

  it('an organisation: organisations.country (default for its administrator, and asked explicitly), not the country of the caller', async () => {
    const w = await s.login('+237691310002');
    const org = (await s.db.query(`INSERT INTO organisations (name, country, currency) VALUES ('Coop BB-08', 'CI', 'XOF') RETURNING id`)).rows[0].id as string;
    await s.db.query(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1, $2, 'admin', '{}'::jsonb, 'actif')`, [w.id, org]);
    expect(await current(w)).toMatchObject({ account_type: 'organisation', account_id: org, country: 'CI' });
    expect(await current(w, `?account_type=organisation&account_id=${org}`)).toMatchObject({ account_type: 'organisation', country: 'CI' });
    // the same caller asking for his own account: his country
    expect(await current(w, `?account_type=user&account_id=${w.id}`)).toMatchObject({ account_type: 'user', country: 'CM' });
  });
});
