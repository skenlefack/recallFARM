import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { aggApi, type Aggregator, type AggregatorTest, type TestKind, type TestStep } from '../../api/aggregators';
import { Card, Dialog, EmptyState, ErrorState, Pill, SkeletonRows } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { ApiError } from '../../api/client';
import { ActionError, TEST_RATE_WINDOW_S, humanize, newId, retrySeconds, tOr } from './common';
import { methodCell, usePacks } from './packs';

/** 429 PAY-AGG-TEST-RATE (5 tests par minute et par administrateur) : delai avant le prochain essai, en secondes (Retry-After, sinon la fenetre). Null pour toute autre erreur. */
export function testRateDelay(e: unknown): number | null {
  return e instanceof ApiError && e.status === 429 && e.rule === 'PAY-AGG-TEST-RATE' ? (retrySeconds(e) ?? TEST_RATE_WINDOW_S) : null;
}

/** Le test payant (vrai paiement) demande une version approuvee ou active. */
export const canPaidTest = (state: string | undefined) => state === 'approuvee' || state === 'active';

/** Pays propose : seulement s'il n'y en a qu'un dans les routes de l'agregateur (« CM:orange_money »). Sinon vide et obligatoire. */
export function singleCountry(routedFor: string[]): string {
  const set = new Set(routedFor.map((r) => r.split(':')[0]).filter((c) => /^[A-Z]{2}$/.test(c)));
  return set.size === 1 ? [...set][0] : '';
}

/** Devise proposee d'apres le parametre `currency` de l'agregateur, jamais une valeur en dur. */
export function suggestedCurrency(params: Record<string, string>): string {
  const c = (params.currency ?? '').toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : '';
}

const PHONE_RE = /^\+[1-9]\d{7,14}$/;

/** Phrase humaine d'une etape de test : « Connexion reussie (240 ms) » ; en cas d'echec, la cause (erreur, reponse de l'agregateur, HTTP) suit. */
/**
 * Identifiant d'un essai : cree une fois et REUTILISE a chaque relance tant qu'aucun rapport final n'est revenu, pour que le serveur
 * reconnaisse le meme essai (409 PAY-AGG-TEST-IN-PROGRESS, puis rapport relu) au lieu de lancer un deuxieme vrai paiement apres une
 * coupure reseau ou un 504. Un nouvel identifiant seulement pour un nouvel essai explicite (apres un rapport) ou une autre cible.
 */
export function useAttemptId() {
  const ref = useRef<{ sig: string; id: string } | null>(null);
  return {
    get: (sig: string): string => {
      if (!ref.current || ref.current.sig !== sig) ref.current = { sig, id: newId() };
      return ref.current.id;
    },
    done: () => {
      ref.current = null;
    },
  };
}

export function stepText(s: TestStep, replayed = false): string {
  const side = s.ok ? 'ok' : 'ko';
  const head = tOr(`agg.step.human.${s.name}.${side}`, t(`agg.step.human.other.${side}`, { name: humanize(s.name).toLowerCase() }));
  const extra: string[] = [];
  if (!s.ok) {
    if (s.error) extra.push(t(`agg.step.error.${s.error}`));
    if (s.outcome) extra.push(t(`agg.outcome.${s.outcome}`));
    if (s.http_status) extra.push(`HTTP ${s.http_status}`);
  }
  // rapport relu : la duree n'a pas ete mesuree, « 0 ms » serait faux
  if (s.latency_ms != null && !replayed) extra.push(t('agg.step.human.ms', { n: String(s.latency_ms) }));
  return extra.length ? `${head} (${extra.join(', ')})` : head;
}

/** Resultat annonce aux lecteurs d'ecran (region role=status, aria-live poli). */
export function resultText(r: AggregatorTest): string {
  return t(r.passed ? 'agg.tests.result.ok' : 'agg.tests.result.ko', { kind: t(`agg.kind.${r.kind}`), n: String(r.version) });
}

function PaidDialog({ agg, version, open, blocked, onClose, onResult, onRate }: { agg: Aggregator; version: number; open: boolean; blocked: boolean; onClose: () => void; onResult: (r: AggregatorTest) => void; onRate: (seconds: number) => void }) {
  const packs = usePacks();
  const attempt = useAttemptId();
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('');
  const [method, setMethod] = useState('');
  const [country, setCountry] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setTouched(false);
      setMethod(agg.methods[0] ?? '');
      setCountry(singleCountry(agg.routed_for));
      setCurrency(suggestedCurrency(agg.params));
    }
  }, [open, agg.methods, agg.routed_for, agg.params]);
  const run = useMutation({
    mutationFn: () => aggApi.runTest(agg.code, { id: attempt.get(`${agg.code}|${version}|paiement_plafonne`), kind: 'paiement_plafonne', version, country, method, phone: phone.trim(), amount: { amount_minor: Number(amount), currency } }),
    onSuccess: (r) => {
      attempt.done(); // rapport final : le prochain essai sera un nouvel essai
      onResult(r);
      close();
    },
    onError: (e) => {
      const wait = testRateDelay(e);
      if (wait != null) onRate(wait);
    },
  });
  const errs = {
    phone: PHONE_RE.test(phone.trim()) ? '' : t('agg.tests.phone.invalid'),
    amount: /^[1-9]\d*$/.test(amount) && Number.isSafeInteger(Number(amount)) ? '' : t('agg.tests.amount.invalid'),
    currency: /^[A-Z]{3}$/.test(currency) ? '' : t('agg.tests.currency.invalid'),
    method: method ? '' : t('agg.tests.method.invalid'),
    country: /^[A-Z]{2}$/.test(country) ? '' : t('agg.tests.country.invalid'),
  };
  const bad = Object.values(errs).some(Boolean);
  function close() {
    run.reset();
    onClose();
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (bad || run.isPending || blocked) return;
    run.mutate();
  };
  const err = (k: keyof typeof errs) => (touched ? errs[k] : '');
  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      title={t('agg.tests.paiement.title', { n: String(version) })}
      description={t('agg.tests.paiement.body')}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('agg.cancel')}
          </button>
          <button type="submit" form="agg-paid-form" className="btn btn-danger" disabled={run.isPending || blocked} aria-busy={run.isPending}>
            {run.isPending ? t('agg.tests.running') : t('agg.tests.run')}
          </button>
        </>
      }
    >
      <form id="agg-paid-form" className="stack" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="agg-paid-phone">{t('agg.tests.phone')}</label>
          <input id="agg-paid-phone" className="input" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={!!err('phone')} aria-describedby="agg-paid-phone-help" data-autofocus />
          <span id="agg-paid-phone-help" className={err('phone') ? 'field-err' : 'muted small'}>
            {err('phone') || t('agg.tests.phone.help')}
          </span>
        </div>
        <div className="field">
          <label htmlFor="agg-paid-amount">{t('agg.tests.amount')}</label>
          <input id="agg-paid-amount" className="input" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.trim())} aria-invalid={!!err('amount')} aria-describedby="agg-paid-amount-help" />
          <span id="agg-paid-amount-help" className={err('amount') ? 'field-err' : 'muted small'}>
            {err('amount') || ' '}
          </span>
        </div>
        <div className="field">
          <label htmlFor="agg-paid-currency">{t('agg.tests.currency')}</label>
          <input id="agg-paid-currency" className="input" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} aria-invalid={!!err('currency')} aria-describedby="agg-paid-currency-help" style={{ width: 90 }} />
          <span id="agg-paid-currency-help" className={err('currency') ? 'field-err' : 'muted small'}>
            {err('currency') || ' '}
          </span>
        </div>
        <div className="field">
          <label htmlFor="agg-paid-method">{t('agg.tests.method')}</label>
          <select id="agg-paid-method" className="input" value={method} onChange={(e) => setMethod(e.target.value)} aria-invalid={!!err('method')}>
            {agg.methods.map((m) => (
              <option key={m} value={m}>
                {methodCell(packs, m)}
              </option>
            ))}
          </select>
          {err('method') && <span className="field-err">{err('method')}</span>}
        </div>
        <div className="field">
          <label htmlFor="agg-paid-country">{t('agg.tests.country')}</label>
          <input id="agg-paid-country" className="input" maxLength={2} value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} aria-invalid={!!err('country')} aria-describedby="agg-paid-country-help" style={{ width: 90 }} />
          <span id="agg-paid-country-help" className={err('country') ? 'field-err' : 'muted small'}>
            {err('country') || ' '}
          </span>
        </div>
        <ActionError error={run.error} />
      </form>
    </Dialog>
  );
}

export default function TestsCard({ agg, canTest, canPay }: { agg: Aggregator; canTest: boolean; canPay: boolean }) {
  const qc = useQueryClient();
  const versions = useQuery({ queryKey: ['admin-aggregator', agg.code, 'versions'], queryFn: () => aggApi.versions(agg.code), select: (x) => x.data ?? [] });
  const tests = useQuery({ queryKey: ['admin-aggregator', agg.code, 'tests'], queryFn: () => aggApi.tests(agg.code), select: (x) => x.data ?? [] });
  const list = versions.data ?? [];
  const [chosen, setChosen] = useState<number | null>(null);
  // par defaut : le brouillon ou la version en cours, sinon l'active
  const fallback = (list.find((v) => ['brouillon', 'soumise', 'approuvee'].includes(v.state)) ?? list.find((v) => v.state === 'active') ?? list[0])?.version ?? null;
  const version = chosen ?? fallback;
  const selected = list.find((v) => v.version === version);
  const [result, setResult] = useState<AggregatorTest | null>(null);
  const [paying, setPaying] = useState(false);
  const attempt = useAttemptId();
  const run = useMutation({
    mutationFn: (kind: Exclude<TestKind, 'paiement_plafonne'>) => aggApi.runTest(agg.code, { id: attempt.get(`${agg.code}|${version}|${kind}`), kind, version: version! }),
    onSuccess: (r) => {
      attempt.done();
      finish(r);
    },
    onError: (e) => {
      const wait = testRateDelay(e);
      if (wait != null) block(wait);
    },
  });
  // apres un 429, les tests restent bloques le temps du Retry-After (le serveur refuserait de toute facon)
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const block = (seconds: number) => {
    setNow(Date.now());
    setBlockedUntil(Date.now() + seconds * 1000);
  };
  useEffect(() => {
    if (blockedUntil <= Date.now()) return;
    const id = setTimeout(() => setNow(Date.now()), blockedUntil - Date.now() + 20);
    return () => clearTimeout(id);
  }, [blockedUntil]);
  const blocked = blockedUntil > now;
  function finish(r: AggregatorTest) {
    setResult(r);
    qc.invalidateQueries({ queryKey: ['admin-aggregator', agg.code] });
  }
  const paidOk = canPaidTest(selected?.state);
  const rows = tests.data ?? [];
  return (
    <Card id="agg-tests" title={t('agg.card.tests')} padded>
      <div className="stack">
        <p className="muted small">{t('agg.tests.help')}</p>
        {canTest && (
          <div className="toolbar">
            <div className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <label htmlFor="agg-test-version">{t('agg.tests.version')}</label>
              <select id="agg-test-version" className="input input-sm" style={{ width: 'auto' }} value={version ?? ''} onChange={(e) => setChosen(Number(e.target.value))}>
                {list.map((v) => (
                  <option key={v.version} value={v.version}>
                    {`v${v.version} · ${tOr(`agg.vstate.${v.state}`, t('agg.vstate.unknown'))}`}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={version == null || run.isPending || blocked} aria-busy={run.isPending} onClick={() => run.mutate('connexion')}>
              {t('agg.tests.connexion')}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={version == null || run.isPending || blocked} aria-busy={run.isPending} onClick={() => run.mutate('solde')}>
              {t('agg.tests.solde')}
            </button>
            {canPay && (
              <button type="button" className="btn btn-danger btn-sm" aria-disabled={!paidOk || version == null} aria-describedby="agg-paid-hint" onClick={() => paidOk && version != null && setPaying(true)}>
                {t('agg.tests.paiement')}
              </button>
            )}
          </div>
        )}
        {canTest && !canPay && (
          <p id="agg-paid-hint" className="muted small">
            {t('agg.tests.paiement.admin')}
          </p>
        )}
        {canPay && (
          <p id="agg-paid-hint" className="muted small">
            {paidOk ? t('agg.tests.paiement.body') : t('agg.tests.paiement.locked')}
          </p>
        )}
        <div role="status" aria-live="polite" data-testid="agg-test-result">
          {run.isPending && <span className="muted">{t('agg.tests.running')}</span>}
          {!run.isPending && result && (
            <p>
              <Pill tone={result.passed ? 'ok' : 'crit'}>{resultText(result)}</Pill>
              {result.replayed && <span className="cell-sub">{t('agg.tests.replayed')}</span>}
            </p>
          )}
        </div>
        <ActionError error={run.error} />
        <section aria-labelledby="agg-test-history">
          <h3 id="agg-test-history" className="card-title" style={{ fontSize: 15, marginBottom: 8 }}>
            {t('agg.tests.history')}
          </h3>
          {tests.isLoading ? (
            <SkeletonRows rows={3} cols={4} />
          ) : tests.isError ? (
            <ErrorState error={tests.error} onRetry={() => tests.refetch()} compact />
          ) : rows.length === 0 ? (
            <EmptyState title={t('agg.tests.empty')} />
          ) : (
            <div className="table-wrap">
              <table className="table table-stack">
                <caption className="sr-only">{t('agg.tests.caption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('agg.tests.col.kind')}</th>
                    <th scope="col">{t('agg.tests.col.version')}</th>
                    <th scope="col">{t('agg.tests.col.result')}</th>
                    <th scope="col">{t('agg.tests.col.date')}</th>
                    <th scope="col">{t('agg.tests.col.steps')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{t(`agg.kind.${r.kind}`)}</td>
                      <td className="num">v{r.version}</td>
                      <td>
                        <Pill tone={r.passed ? 'ok' : 'crit'}>{t(r.passed ? 'agg.tests.passed' : 'agg.tests.failed')}</Pill>
                      </td>
                      <td className="num">{dateTime(r.ran_at)}</td>
                      <td>
                        {r.replayed && <span className="cell-sub">{t('agg.tests.replayed')}</span>}
                        {r.steps.map((s) => (
                          <span key={s.name} className="cell-sub">
                            {stepText(s, r.replayed === true)}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      {version != null && <PaidDialog agg={agg} version={version} open={paying} blocked={blocked} onClose={() => setPaying(false)} onResult={finish} onRate={block} />}
    </Card>
  );
}
