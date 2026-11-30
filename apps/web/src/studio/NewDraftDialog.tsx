/** Nouveau brouillon : le numero de version est propose par le serveur, au-dessus de la base et de la source du depot (ENGINES.md §4.4). */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { api } from '../api/endpoints';
import type { PackVersion } from '../api/types';
import { Dialog, FieldErrors } from '../components/ui';
import { t } from '../lib/i18n';

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function NewDraftDialog({ code, open, onClose, onCreated }: { code: string; open: boolean; onClose: () => void; onCreated: (v: PackVersion) => void }) {
  const qc = useQueryClient();
  const [version, setVersion] = useState('');
  const bad = version !== '' && !SEMVER.test(version);
  const m = useMutation({
    mutationFn: () => api.createDraft(code, version || undefined),
    onSuccess: (v) => {
      qc.invalidateQueries({ queryKey: ['studio-packs'] });
      onCreated(v);
    },
  });
  const refused = m.error instanceof ApiError ? m.error.fields?.version : undefined;
  const described = ['draft-version-help', bad ? 'draft-version-bad' : '', refused ? 'draft-version-refused' : ''].filter(Boolean).join(' ');
  return (
    <Dialog
      open={open}
      onClose={() => (m.reset(), onClose())}
      title={t('draft.title')}
      description={t('draft.desc', { code })}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('draft.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={m.isPending || bad} onClick={() => m.mutate()}>
            {m.isPending ? t('draft.busy') : t('draft.create')}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="draft-version">{t('draft.version')}</label>
        <input id="draft-version" className="input mono" value={version} placeholder={t('draft.placeholder')} aria-invalid={bad || !!refused} aria-describedby={described} onChange={(e) => setVersion(e.target.value.trim())} data-autofocus />
        <p id="draft-version-help" className="muted small">
          {t('draft.help')}
        </p>
        {bad && (
          <p id="draft-version-bad" className="form-error">
            {t('draft.bad')}
          </p>
        )}
        {refused && (
          <p id="draft-version-refused" className="form-error" role="alert">
            {refused}
          </p>
        )}
      </div>
      {m.error && !refused && <FieldErrors error={m.error} />}
    </Dialog>
  );
}
