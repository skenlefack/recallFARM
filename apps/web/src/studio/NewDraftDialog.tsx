/** Nouveau brouillon : le numero de version est propose par le serveur, au-dessus de la base et de la source du depot (ENGINES.md §4.4). */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { api } from '../api/endpoints';
import type { PackVersion } from '../api/types';
import { Dialog, FieldErrors } from '../components/ui';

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
  return (
    <Dialog
      open={open}
      onClose={() => (m.reset(), onClose())}
      title="Nouveau brouillon"
      description={`Partir de la version servie de ${code}.`}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="button" className="btn btn-primary" disabled={m.isPending || bad} onClick={() => m.mutate()}>
            {m.isPending ? 'Création…' : 'Créer le brouillon'}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="draft-version">Numéro de version (facultatif)</label>
        <input id="draft-version" className="input mono" value={version} placeholder="proposé automatiquement" aria-invalid={bad || !!refused} aria-describedby="draft-version-help" onChange={(e) => setVersion(e.target.value.trim())} data-autofocus />
        <p id="draft-version-help" className="muted small">
          Laissé vide, le numéro proposé est le premier au-dessus de toutes les versions connues du pack, source du dépôt comprise (sinon l'application mobile embarquerait une version plus haute que celle servie).
        </p>
        {bad && <p className="form-error">Forme attendue : 1.2.3</p>}
        {refused && (
          <p className="form-error" role="alert">
            {refused}
          </p>
        )}
      </div>
      {m.error && !refused && <FieldErrors error={m.error} />}
    </Dialog>
  );
}
