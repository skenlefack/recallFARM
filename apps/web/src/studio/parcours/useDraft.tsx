/**
 * Brouillon en cours d'edition : le document complet est ecrit par PATCH avec l'empreinte lue (409 PARC-EMPREINTE si quelqu'un
 * d'autre a ecrit entre-temps). Les modifications partent apres un court delai ; `flush` attend la fin de l'enregistrement.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { parcoursApi, type Issue, type ParcoursDocument, type ParcoursVersionView } from '../../api/parcours';

export const SAVE_DELAY_MS = 500;

export type SaveState = { kind: 'saved'; at: number } | { kind: 'dirty' } | { kind: 'saving' } | { kind: 'conflict' } | { kind: 'failed'; message: string; status?: number };

export interface Draft {
  version: ParcoursVersionView;
  doc: ParcoursDocument;
  readOnly: boolean;
  save: SaveState;
  issues: Issue[];
  setIssues: (i: Issue[]) => void;
  update: (fn: (d: ParcoursDocument) => ParcoursDocument) => void;
  /** Attend la fin de l'enregistrement ; REJETTE si le brouillon n'a pas pu etre enregistre (l'appelant s'interrompt). */
  flush: () => Promise<ParcoursVersionView>;
  /** Copie du document local (JSON), pour ne rien perdre avant de recharger. */
  localCopy: () => string;
  retry: () => void;
  reload: () => void;
  panelEl: HTMLElement | null;
}

const Ctx = createContext<Draft | null>(null);
export const DraftProvider = ({ value, children }: { value: Draft; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
export function useEditor(): Draft {
  const v = useContext(Ctx);
  if (!v) throw new Error('useEditor hors de l’éditeur de parcours');
  return v;
}

export function useDraft(versionId: string, canEdit: (v: ParcoursVersionView) => boolean, panelEl: HTMLElement | null): { query: ReturnType<typeof useQuery<ParcoursVersionView>>; draft: Draft | null } {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['parcours-version', versionId], queryFn: () => parcoursApi.version(versionId), staleTime: 0 });
  const [doc, setDoc] = useState<ParcoursDocument | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'saved', at: Date.now() });
  const [issues, setIssues] = useState<Issue[]>([]);
  const docRef = useRef<ParcoursDocument | null>(null);
  const hashRef = useRef<string>('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<ParcoursVersionView | null> | null>(null);
  const dirty = useRef(false);
  const loadedFor = useRef<string>('');
  const latest = useRef<ParcoursVersionView | undefined>(undefined);
  const doSaveRef = useRef<() => Promise<ParcoursVersionView | null>>(async () => null);
  latest.current = query.data;

  // premiere lecture, puis relecture voulue (« Voir les changements ») : le document local repart du serveur
  useEffect(() => {
    const v = query.data;
    if (!v) return;
    const key = `${v.id}:${v.content_hash}`;
    if (loadedFor.current === key || (dirty.current && loadedFor.current.startsWith(`${v.id}:`))) return;
    loadedFor.current = key;
    docRef.current = v.content;
    hashRef.current = v.content_hash;
    setDoc(v.content);
    setSave({ kind: 'saved', at: Date.parse(v.updated_at ?? v.created_at) || Date.now() });
  }, [query.data]);

  const doSave = useCallback(async (): Promise<ParcoursVersionView | null> => {
    if (inflight.current) await inflight.current.catch(() => null);
    if (!dirty.current || !docRef.current) return null;
    const sent = docRef.current;
    setSave({ kind: 'saving' });
    const p = (async () => {
      try {
        const v = await parcoursApi.patch(versionId, { content: sent, expected_content_hash: hashRef.current });
        hashRef.current = v.content_hash;
        loadedFor.current = `${v.id}:${v.content_hash}`;
        dirty.current = docRef.current !== sent;
        qc.setQueryData(['parcours-version', versionId], v);
        setIssues([]);
        if (dirty.current) {
          setSave({ kind: 'dirty' });
          timer.current = setTimeout(() => void doSave(), SAVE_DELAY_MS);
        } else setSave({ kind: 'saved', at: Date.now() });
        return v;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'PARC-EMPREINTE') setSave({ kind: 'conflict' });
        else {
          const found = e instanceof ApiError ? (e.details?.issues as Issue[] | undefined) : undefined;
          if (found) setIssues(found);
          // le message du serveur (422, 413...) est montre tel quel, avec son statut
          setSave({ kind: 'failed', message: e instanceof Error ? e.message : '', status: e instanceof ApiError ? e.status : undefined });
        }
        return null;
      }
    })();
    inflight.current = p;
    return p;
  }, [qc, versionId]);

  doSaveRef.current = doSave;

  const update = useCallback(
    (fn: (d: ParcoursDocument) => ParcoursDocument) => {
      if (!docRef.current) return;
      const next = fn(docRef.current);
      if (next === docRef.current) return;
      docRef.current = next;
      dirty.current = true;
      setDoc(next);
      setSave({ kind: 'dirty' });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void doSave(), SAVE_DELAY_MS);
    },
    [doSave],
  );

  const flush = useCallback(async (): Promise<ParcoursVersionView> => {
    if (timer.current) clearTimeout(timer.current);
    if (inflight.current) await inflight.current.catch(() => null);
    if (dirty.current) {
      // l'utilisateur peut avoir tape pendant l'enregistrement : une seconde passe, pas plus
      let v: ParcoursVersionView | null = null;
      for (let pass = 0; pass < 2 && dirty.current; pass++) {
        if (timer.current) clearTimeout(timer.current);
        v = await doSave();
        if (!v) break;
      }
      if (!v || dirty.current) throw new Error('flush');
      return v;
    }
    const cached = qc.getQueryData<ParcoursVersionView>(['parcours-version', versionId]) ?? latest.current;
    if (!cached) throw new Error('flush');
    return cached;
  }, [doSave, qc, versionId]);

  const localCopy = useCallback(() => JSON.stringify(docRef.current ?? {}, null, 2), []);

  // fermeture de l'espace (changement de parcours ou de page) : ce qui n'est pas enregistre part avant de s'en aller
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (dirty.current) void doSaveRef.current();
    },
    [],
  );

  // fermeture de l'onglet tant que le brouillon n'est pas enregistre : confirmation du navigateur
  const pending = save.kind !== 'saved';
  useEffect(() => {
    if (!pending) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [pending]);

  const reload = useCallback(() => {
    dirty.current = false;
    loadedFor.current = '';
    void query.refetch();
  }, [query]);
  const retry = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    void doSave();
  }, [doSave]);

  const v = query.data;
  const draft: Draft | null = v && doc ? { version: { ...v, content: doc }, doc, readOnly: !canEdit({ ...v, content: doc }), save, issues, setIssues, update, flush, localCopy, retry, reload, panelEl } : null;
  return { query, draft };
}
