import type { Aggregator } from '../../api/aggregators';
import { Card, Pill, useToast } from '../../components/ui';
import { t } from '../../lib/i18n';
import { humanize, norm, tOr } from './common';

/** Ce que l'administrateur declare chez l'agregateur : adresses de rappel, IP sortantes, et hotes que nous appelons. */
export default function CallbackCard({ agg }: { agg: Aggregator }) {
  const toast = useToast();
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast(t('agg.callback.copied'));
    } catch {
      toast(t('agg.callback.failed'), 'err');
    }
  };
  const urls = Object.entries(agg.callback_urls);
  const ips = agg.egress_ips ?? [];
  return (
    <Card id="agg-callback" title={t('agg.card.callback')} padded>
      <div className="stack">
        <section aria-labelledby="agg-cb-title">
          <h3 id="agg-cb-title" className="card-title" style={{ fontSize: 15, marginBottom: 8 }}>
            {t('agg.callback.title')}
          </h3>
          {urls.length === 0 ? (
            <p className="muted">{t('agg.callback.empty')}</p>
          ) : (
            <ul className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {urls.map(([name, url]) => (
                <li key={name}>
                  <span>
                    <strong>{tOr(`agg.callback.name.${name}`, humanize(name))}</strong>
                    {norm(tOr(`agg.callback.name.${name}`, humanize(name))) !== norm(name) && <span className="muted small mono"> ({name})</span>}
                    <span className="cell-sub mono" data-testid={`agg-url-${name}`}>
                      {url}
                    </span>
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(url)} aria-label={t('agg.callback.copy.label', { name })}>
                    {t('agg.callback.copy')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="agg-ip-title">
          <h3 id="agg-ip-title" className="card-title" style={{ fontSize: 15, marginBottom: 8 }}>
            {t('agg.ips.title')}
          </h3>
          <p className="muted small">{t('agg.ips.help')}</p>
          {ips.length === 0 ? (
            <p className="muted">{t('agg.ips.empty')}</p>
          ) : (
            <ul className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {ips.map((ip) => (
                <li key={ip}>
                  <span className="mono">{ip}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="agg-hosts-title">
          <h3 id="agg-hosts-title" className="card-title" style={{ fontSize: 15, marginBottom: 8 }}>
            {t('agg.hosts.title')}
          </h3>
          <ul className="list-rows" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {agg.hosts.map((h) => (
              <li key={h.host}>
                <span className="mono">{h.host}</span>
                <Pill tone={h.allowed ? 'ok' : 'warn'}>{t(h.allowed ? 'agg.hosts.allowed' : 'agg.hosts.blocked')}</Pill>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Card>
  );
}
