/** « Sources par valeur » : sources de l'element et, champ par champ, celles qui etayent une valeur precise (D-17 P-11.1). */
import { useState } from 'react';
import type { ParcoursDocument, Sourced } from '../../api/parcours';
import { t } from '../../lib/i18n';
import { SourceTags } from './parts';

const SOURCE_MAX = 10;

function toggle(list: readonly string[], code: string): string[] {
  return list.includes(code) ? list.filter((c) => c !== code) : [...list, code];
}

export function SourceEditor({ item, fieldKeys, doc, disabled, onChange }: { item: Sourced & { code: string }; fieldKeys: string[]; doc: ParcoursDocument; disabled: boolean; onChange: (part: Partial<Sourced>) => void }) {
  const all = doc.sources ?? [];
  const [msg, setMsg] = useState('');
  const setItem = (code: string) => {
    const next = toggle(item.sources, code);
    // au moins une source, dix au plus (contrat) : le refus est annonce, il n'est pas silencieux
    if (next.length === 0 || next.length > SOURCE_MAX) return setMsg(t(next.length === 0 ? 'parc.src.leastOne' : 'parc.src.atMost'));
    setMsg('');
    onChange({ sources: next });
  };
  const setField = (field: string, code: string) => {
    const cur = item.field_sources?.[field] ?? [];
    const next = toggle(cur, code);
    const fs = { ...(item.field_sources ?? {}) };
    if (next.length === 0) delete fs[field];
    else fs[field] = next.slice(0, SOURCE_MAX);
    onChange({ field_sources: Object.keys(fs).length ? fs : undefined });
  };
  if (all.length === 0) {
    return (
      <div className="pc-srcbox">
        <h4>{t('parc.panel.sources')}</h4>
        <p className="pc-muted">{t('parc.src.pick.none')}</p>
      </div>
    );
  }
  return (
    <div className="pc-srcbox">
      <h4>{t('parc.panel.sources')}</h4>
      <p className="pc-hint" role="status">
        {msg}
      </p>
      <fieldset className="pc-fs">
        <legend>{t('parc.src.pick')}</legend>
        {all.map((s) => (
          <label key={s.code} className="pc-opt">
            <input type="checkbox" disabled={disabled} checked={item.sources.includes(s.code)} onChange={() => setItem(s.code)} />
            <span className="pc-mono">{s.code}</span>
          </label>
        ))}
      </fieldset>
      {fieldKeys.map((f) => (
        <fieldset key={f} className="pc-fs">
          <legend className="pc-mono">{f}</legend>
          <SourceTags ids={item.field_sources?.[f]} sources={all} />
          {all.map((s) => (
            <label key={s.code} className="pc-opt">
              <input type="checkbox" disabled={disabled} aria-label={`${f} · ${s.code}`} checked={(item.field_sources?.[f] ?? []).includes(s.code)} onChange={() => setField(f, s.code)} />
              <span className="pc-mono">{s.code}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}
