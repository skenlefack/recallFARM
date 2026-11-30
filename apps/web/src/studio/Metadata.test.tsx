import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError, setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import type { ForceRequestView, PackContent } from '../api/types';
import { versions } from '../mocks/db';
import { mockTransport } from '../mocks/server';
import { expectNoSeriousViolations } from '../test/a11y';
import { renderApp } from '../test/utils';
import { STUDIO_EN, STUDIO_FR } from '../lib/i18n-studio';
import { ForceBox, ForceRequestPanel, forcibleOf, forceRequestOf, subjectsText, useForce, validForceReason } from './Force';
import { MetadataEditor, entitiesOf, normalise, rowIssue, rowsOf, timezoneKnown } from './MetadataEditor';
import Workspace from './Workspace';

afterEach(() => {
  setTransport(null);
  session.clear();
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Le serveur simule, sauf les routes que le test remplace. */
const over = (fn: (method: string, url: string, body: unknown) => Response | null): Transport => async (method, url, init) => {
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  return fn(method, url, body) ?? mockTransport(method, url, init);
};

const FR_BASE: ForceRequestView = { reason: 'Entite dog deplacee vers filiere.b', subjects: { dog: 41, batch: 2 }, requested_by: 'u-jeanmarc', at: '2026-11-29T10:00:00Z' };
/** Demande faite par u-super, l'utilisateur connecte des parcours de publication. */
const FR = { ...FR_BASE, requested_by: 'u-super' };
const FR_OTHER = FR_BASE;

function open(user: string, versionId: string, section: string) {
  session.setTokens(`mock-at.${user}.1`, `mock-rt.${user}.1`, 'login');
  return renderApp(
    <Routes>
      <Route path="/admin/studio/v/:versionId/:section" element={<Workspace />} />
    </Routes>,
    `/admin/studio/v/${versionId}/${section}`,
  );
}

describe('fonctions pures des metadonnees (ENGINES.md §4)', () => {
  it('normalise : bords U+0020/09/0A/0D et A-Z seulement', () => {
    expect(normalise(' \tPorcin\r\n')).toBe('porcin');
    expect(normalise('É\u0085')).toBe('É\u0085');
  });
  it('lignes d\'entite : espece obligatoire, maladie et duree ensemble', () => {
    expect(rowIssue({ type: 'dog', species: '', disease: '', days: '' })).toMatch(/espèce/);
    expect(rowIssue({ type: 'dog', species: 'a', disease: 'm', days: '' })).toMatch(/1 et 3650/);
    expect(rowIssue({ type: 'dog', species: 'a', disease: 'm', days: '4000' })).toMatch(/1 et 3650/);
    expect(rowIssue({ type: 'dog', species: 'a', disease: '', days: '30' })).toMatch(/maladie/);
    expect(rowIssue({ type: 'dog', species: 'a', disease: 'm', days: '365' })).toBeNull();
    expect(rowIssue({ type: 'dog', species: 'a', disease: '', days: '' })).toBeNull();
  });
  it('rowsOf et entitiesOf sont inverses', () => {
    const e = { batch: { species: 'a' }, dog: { species: 'b', validity_rule: { disease: 'm', default_every_days: 365 } } };
    expect(entitiesOf(rowsOf(e))).toEqual(e);
    expect(rowsOf(undefined)).toEqual([]);
  });
  it('fuseau : reconnu par le runtime', () => {
    expect(timezoneKnown('UTC')).toBe(true);
    expect(timezoneKnown('Nulle/Part')).toBe(false);
    expect(timezoneKnown('')).toBe(false);
  });
  it('lit force_request et forcible dans le 422', () => {
    const e = new ApiError(422, 'BUSINESS_RULE', 'x', undefined, { rule: 'RG-PAR-04', force_request: FR, forcible: [{ path: 'entities.dog', message: 'm' }] });
    expect(forceRequestOf(e)).toEqual(FR);
    expect(forcibleOf(e)).toHaveLength(1);
    expect(forceRequestOf(new Error('x'))).toBeNull();
    expect(forceRequestOf(new ApiError(422, 'X', 'x'))).toBeNull();
    expect(forcibleOf(new ApiError(422, 'X', 'x'))).toEqual([]);
    expect(forcibleOf(null)).toEqual([]);
  });
  it('motif : 10 a 1000 caracteres', () => {
    expect(validForceReason('court')).toBe(false);
    expect(validForceReason('  un motif suffisant ')).toBe(true);
    expect(validForceReason('x'.repeat(1001))).toBe(false);
    expect(subjectsText({})).toBe('aucun sujet compté');
    expect(subjectsText({ dog: 41 })).toBe('41 chiens');
    expect(subjectsText({ inconnu: 2 })).toBe('2 inconnu');
  });
});

describe('composants', () => {
  it('ForceRequestPanel : motif, sujets par type, demandeur, date, et le libelle de l\'approbation posterieure', async () => {
    const { container } = render(<ForceRequestPanel request={FR} meId="u-autre" />);
    expect(screen.getByText(/Entite dog deplacee vers filiere.b/)).toBeInTheDocument();
    expect(screen.getByText(/41 chiens, 2 lots/)).toBeInTheDocument();
    expect(screen.getByText('u-super')).toBeInTheDocument();
    expect(screen.getByText(/Seule une approbation donnée après cette demande, par une autre personne/)).toBeInTheDocument();
    await expectNoSeriousViolations(container);
    render(<ForceRequestPanel request={{ ...FR, requested_by: null }} meId="u-jeanmarc" />);
    expect(screen.getAllByText('Demandeur')[1].parentElement).toHaveTextContent('inconnu');
  });

  it('ForceBox : rien sans erreur forcable, motif exige une fois la case cochee', async () => {
    const onChange = vi.fn();
    const { rerender, container } = render(<ForceBox forcible={[]} value={{ on: false, reason: '' }} onChange={onChange} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ForceBox forcible={[{ path: 'entities.dog', message: "type d'entite dog retire" }]} counts={{ dog: 3 }} value={{ on: false, reason: '' }} onChange={onChange} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /Forcer/ }));
    expect(onChange).toHaveBeenCalledWith({ on: true, reason: '' });
    rerender(<ForceBox forcible={[{ path: 'entities.dog', message: 'm' }]} value={{ on: true, reason: 'court' }} onChange={onChange} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/au moins 10 caractères/);
    await expectNoSeriousViolations(container);
  });

  it('MetadataEditor pays : fuseau saisi, efface, erreurs et avertissements du serveur', async () => {
    const update = vi.fn();
    const content = { pack: 'p', version: '1.0.0', level: 'pays', objects: [], timezone: 'Nulle/Part' } as PackContent;
    const { container } = render(
      <MetadataEditor content={content} editable update={update} species={[]} diseases={[]} i18n={{}} errors={[{ path: 'timezone', message: 'fuseau inconnu du runtime' }]} />,
    );
    expect(screen.getByText(/Fuseau inconnu de ce navigateur/)).toBeInTheDocument();
    expect(screen.getByText('fuseau inconnu du runtime')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox', { name: 'Fuseau horaire' }), 'x');
    const apply = update.mock.calls.at(-1)![0] as (c: PackContent) => void;
    const c = structuredClone(content);
    apply(c);
    expect(c.timezone).toBe('Nulle/Partx');
    await userEvent.clear(screen.getByRole('combobox', { name: 'Fuseau horaire' }));
    const clear = update.mock.calls.at(-1)![0] as (c: PackContent) => void;
    clear(c);
    expect(c.timezone).toBeUndefined();
    await expectNoSeriousViolations(container);
  });

  it('MetadataEditor autre niveau : message neutre', () => {
    render(<MetadataEditor content={{ pack: 'o', version: '1.0.0', level: 'org', objects: [] }} editable update={vi.fn()} species={[]} diseases={[]} i18n={{}} errors={[]} />);
    expect(screen.getByText(/dans un pack filière ou un pack pays/)).toBeInTheDocument();
  });

  it('MetadataEditor filiere : ordre, retrait, premiere canonique, entites incompletes non enregistrees', async () => {
    const calls: PackContent[] = [];
    const start = { pack: 'f', version: '1.0.0', level: 'filiere', objects: [], speculations: ['a', 'b', 'c'], entities: { batch: { species: 'sp1' } } } as PackContent;
    function Harness() {
      const [content, setContent] = useState(start);
      const update = (fn: (c: PackContent) => void) => {
        const next = structuredClone(content);
        fn(next);
        calls.push(next);
        setContent(next);
      };
      return <MetadataEditor content={content} editable update={update} species={['sp1', 'sp2']} diseases={['m1']} i18n={{ sp1: 'Espece un' }} errors={[]} />;
    }
    const { container } = render(<Harness />);
    expect(screen.getByLabelText('Spéculation 1 (canonique)')).toHaveValue('a');
    expect(screen.getByRole('button', { name: 'Monter la spéculation a' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Descendre la spéculation a' }));
    expect(calls.at(-1)!.speculations).toEqual(['b', 'a', 'c']);
    await userEvent.click(screen.getByRole('button', { name: 'Retirer la spéculation c' }));
    expect(calls.at(-1)!.speculations).toEqual(['b', 'a']);
    await userEvent.click(screen.getByRole('button', { name: 'Monter la spéculation a' }));
    expect(calls.at(-1)!.speculations).toEqual(['a', 'b']);
    await userEvent.click(screen.getByRole('button', { name: 'Ajouter une spéculation' }));
    expect(calls.at(-1)!.speculations).toEqual(['a', 'b', '']);

    // entite : maladie sans duree -> rien d'enregistre ; duree donnee -> enregistre
    const before = calls.length;
    await userEvent.selectOptions(screen.getByLabelText('Maladie de la validité'), 'm1');
    expect(calls.length).toBe(before);
    expect(screen.getByText(/Durée de validité : un nombre entier/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Durée de validité (jours)'), '90');
    expect(calls.at(-1)!.entities).toEqual({ batch: { species: 'sp1', validity_rule: { disease: 'm1', default_every_days: 90 } } });
    await userEvent.selectOptions(screen.getByLabelText('Espèce'), 'sp2');
    expect(calls.at(-1)!.entities!.batch.species).toBe('sp2');
    await userEvent.click(screen.getByRole('button', { name: "Ajouter l'entité dog" }));
    expect(screen.getAllByLabelText('Espèce')).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button', { name: /Retirer l'entité/ })[1]);
    expect(screen.getAllByLabelText('Espèce')).toHaveLength(1);
    await expectNoSeriousViolations(container);
  });

  it('MetadataEditor lecture seule : aucun bouton d\'edition', () => {
    render(<MetadataEditor content={{ pack: 'f', version: '1.0.0', level: 'filiere', objects: [], speculations: [], entities: {} }} editable={false} update={vi.fn()} species={[]} diseases={[]} i18n={{}} errors={[]} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/Aucune spéculation/)).toBeInTheDocument();
    expect(screen.getByText(/n'en fournit pas/)).toBeInTheDocument();
  });
});

describe('studio : editeur de metadonnees dans l\'espace de travail', () => {
  it('enregistre la liste ordonnee par PATCH (contenu complet) et affiche erreurs et avertissements', async () => {
    const patches: { content: PackContent }[] = [];
    setTransport(
      over((method, url, body) => {
        if (method === 'PATCH' && url.endsWith('/studio/versions/v-porcin-200')) patches.push(body as { content: PackContent });
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { errors: [{ path: 'speculations[0]', message: 'alias porcin deja declare par filiere.x' }], warnings: [{ path: 'entities.animal', message: 'entite deja fournie par un autre pack' }] });
        return null;
      }),
    );
    const { container } = open('u-jeanmarc', 'v-porcin-200', 'metadonnees');
    expect(await screen.findByRole('heading', { name: 'Spéculations' })).toBeInTheDocument();
    expect(screen.getByLabelText('Spéculation 1 (canonique)')).toHaveValue('porcin');
    const meta = screen.getByRole('heading', { name: 'Entités' }).closest('section')!;
    // l'avertissement est affiche une seule fois, dans le bandeau commun
    await waitFor(() => expect(screen.getAllByText('entite deja fournie par un autre pack')).toHaveLength(1));
    expect(screen.getByText('alias porcin deja declare par filiere.x', { selector: 'li.tone-crit' })).toBeInTheDocument();
    // les especes proposees viennent de la pile (species_profile du socle)
    await waitFor(() => expect(within(meta).getByRole('option', { name: /lapin/ })).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Ajouter une spéculation' }));
    await userEvent.type(screen.getByLabelText('Spéculation 2'), ' Truie ');
    await userEvent.tab();
    expect(screen.getByLabelText('Spéculation 2')).toHaveValue('truie');
    // Attend le PATCH qui porte la liste finale : un PATCH anterieur (entree vide ajoutee) peut arriver le premier
    // sous charge ; verifier le premier recu rendait le test instable.
    await waitFor(() => expect(patches.at(-1)?.content.speculations).toEqual(['porcin', 'truie']), { timeout: 8000 });
    const last = patches[patches.length - 1].content;
    expect(last.speculations).toEqual(['porcin', 'truie']);
    expect(last.objects.length).toBeGreaterThan(5);
    await expectNoSeriousViolations(container);
  }, 20_000);

  it('pack pays publie : fuseau en lecture seule', async () => {
    setTransport(mockTransport);
    open('u-jeanmarc', versions.find((v) => v.pack === 'pays.CM')!.id, 'metadonnees');
    expect(await screen.findByRole('heading', { name: 'Fuseau horaire' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Fuseau horaire' })).toBeDisabled();
  });

  it('le serveur simule signale les metadonnees manquantes d\'une filiere', async () => {
    const draft = versions.find((v) => v.id === 'v-porcin-200')!;
    const saved = draft.content.entities;
    setTransport(mockTransport);
    delete draft.content.entities;
    try {
      open('u-jeanmarc', 'v-porcin-200', 'metadonnees');
      expect((await screen.findAllByText(/obligatoire pour une nouvelle version filiere \(\{\} si/, {}, { timeout: 5000 })).length).toBeGreaterThan(0);
    } finally {
      draft.content.entities = saved;
    }
  });
});


const FORCIBLE = { path: 'entities.animal', message: "type d'entite animal retire alors que 41 sujet(s) en dependent" };
const draft = () => versions.find((x) => x.id === 'v-porcin-200')!;

describe('studio : demande de forcage et approbation (RG-PAR-04, contre-revue v11 M1)', () => {
  it('B1 : un brouillon qui ne porte que des erreurs forcables peut etre soumis', async () => {
    const posted: string[] = [];
    setTransport(
      over((method, url) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'brouillon', force_request: null });
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { valid: false, errors: [FORCIBLE], forcible: [FORCIBLE], forced_counts: { animal: 41 } });
        if (method === 'POST' && url.endsWith('/submit')) {
          posted.push(url);
          return json(200, { ...draft(), status: 'en_revue' });
        }
        return null;
      }),
    );
    open('u-jeanmarc', 'v-porcin-200', 'protocoles');
    expect(await screen.findByText(/forçable à la publication/)).toBeInTheDocument();
    const btn = (await screen.findAllByRole('button', { name: 'Demander la relecture' }))[0];
    await waitFor(() => expect(btn).toBeEnabled());
    await userEvent.click(btn);
    await waitFor(() => expect(posted).toHaveLength(1));
  });

  it('B1 : une erreur non forcable bloque toujours la demande de relecture', async () => {
    setTransport(
      over((method, url) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'brouillon', force_request: null });
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { errors: [FORCIBLE, { path: 'entities.animal.species', message: 'espece absente' }], forcible: [FORCIBLE] });
        return null;
      }),
    );
    open('u-jeanmarc', 'v-porcin-200', 'protocoles');
    await screen.findByText(/espece absente/);
    expect((await screen.findAllByRole('button', { name: 'Demander la relecture' }))[0]).toBeDisabled();
  });

  it('B2 : version approuvee portant une demande de forcage : relire la demande, panneau avant Approuver, POST /reviews', async () => {
    const reviews: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'teste', force_request: FR });
        if (method === 'POST' && url.endsWith('/reviews')) {
          reviews.push(body);
          return json(200, { ...draft(), status: 'teste' });
        }
        return null;
      }),
    );
    open('u-mbarga', 'v-porcin-200', 'protocoles');
    await userEvent.click(await screen.findByRole('button', { name: 'Relire la demande de forçage' }));
    const dialog = await screen.findByRole('dialog', { name: 'Relecture vétérinaire' });
    const panel = within(dialog).getByRole('region', { name: 'Demande de forçage' });
    const approve = within(dialog).getByRole('button', { name: 'Approuver' });
    expect(panel.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel).toHaveTextContent(/41 chiens, 2 lots/);
    expect(panel).toHaveTextContent(/Seule une approbation donnée après cette demande/);
    expect(within(dialog).queryByRole('radio', { name: /Refuser/ })).not.toBeInTheDocument();
    await expectNoSeriousViolations(dialog);
    await userEvent.click(approve);
    await waitFor(() => expect(reviews).toEqual([{ decision: 'approuve', comments: '' }]));
  });

  it('parcours serveur : publication forcee, 422 RG-PAR-04 sans forcible, demande affichee, motif pre-rempli, publication', async () => {
    const sent: unknown[] = [];
    let requested = false;
    setTransport(
      over((method, url, body) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'teste', force_request: null });
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { errors: [FORCIBLE], forcible: [FORCIBLE], forced_counts: { animal: 41 } });
        if (method === 'POST' && url.endsWith('/publish')) {
          sent.push(body);
          if (!requested) {
            requested = true;
            // le vrai 422 RG-PAR-04 : errors + force_request, pas de forcible
            return json(422, { error: { code: 'BUSINESS_RULE', message: 'Une autre personne doit approuver le forçage.', details: { rule: 'RG-PAR-04', errors: [FORCIBLE], force_request: FR } } });
          }
          return json(200, { ...draft(), status: 'publie' });
        }
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    let dialog = await screen.findByRole('dialog', { name: 'Publier la version' });
    const publish = within(dialog).getByRole('button', { name: /Publier à/ });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Forcer/ }));
    expect(publish).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/Motif du forçage/), 'Entite deplacee, sujets repris par le repli');
    expect(publish).toBeEnabled();
    await userEvent.click(publish);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ rollout_pct: 10, force_entities: { reason: 'Entite deplacee, sujets repris par le repli' } });
    // M3 : il faut l'approbation d'un relecteur, pas « demandez a un publieur »
    const notice = await screen.findByText(/Demandez à un relecteur d'approuver la demande/);
    expect(notice.closest('[role="alert"]')).toHaveTextContent(/41 chiens, 2 lots/);
    expect(notice.closest('[role="alert"]')).not.toHaveTextContent(/rôle publieur/);
    // M2 : a la reouverture, la case est cochee et le motif est celui de la demande
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    dialog = await screen.findByRole('dialog', { name: 'Publier la version' });
    expect(within(dialog).getByRole('checkbox', { name: /Forcer/ })).toBeChecked();
    await waitFor(() => expect(within(dialog).getByLabelText(/Motif du forçage/)).toHaveValue(FR.reason));
    await userEvent.click(within(dialog).getByRole('button', { name: /Publier à/ }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ force_entities: { reason: FR.reason } });
  });

  it('M1 : sans case visible, aucun force_entities ; l\'etat de forcage repart de zero a la fermeture', async () => {
    const sent: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'teste', force_request: null });
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { errors: [], valid: true });
        if (method === 'POST' && url.endsWith('/publish')) {
          sent.push(body);
          return json(422, { error: { code: 'BUSINESS_RULE', message: 'Erreurs de validation', details: { rule: 'RG-PAR-01', forcible: [FORCIBLE] } } });
        }
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Publier la version' });
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /Publier à/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty('force_entities');
    // le 422 RG-PAR-01 porte `forcible` : la case apparait, decochee
    const box = await within(dialog).findByRole('checkbox', { name: /Forcer/ });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    const again = await screen.findByRole('dialog', { name: 'Publier la version' });
    expect(within(again).getByRole('checkbox', { name: /Forcer/ })).not.toBeChecked();
  });

  it('retour arriere force : forcable retenu apres le 422 RG-PAR-04, motif pre-rempli, approbation seule', async () => {
    const sent: unknown[] = [];
    let step = 0;
    setTransport(
      over((method, url, body) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'retire', force_request: step >= 2 ? FR : null });
        if (method === 'POST' && url.endsWith('/rollback')) {
          sent.push(body);
          step++;
          if (step === 1) return json(422, { error: { code: 'BUSINESS_RULE', message: 'Erreurs de validation', details: { rule: 'RG-PAR-01', forcible: [FORCIBLE] } } });
          return json(422, { error: { code: 'BUSINESS_RULE', message: 'Approbation requise', details: { rule: 'RG-PAR-04', errors: [FORCIBLE], force_request: FR } } });
        }
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click(await screen.findByRole('button', { name: 'Revenir à cette version' }));
    let dialog = await screen.findByRole('dialog', { name: 'Revenir à cette version' });
    await userEvent.type(within(dialog).getByLabelText('Raison du retour arrière'), 'regression constatee');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revenir à cette version' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ to_version: '2.0.0', reason: 'regression constatee' });
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: /Forcer/ }));
    await userEvent.type(within(dialog).getByLabelText(/Motif du forçage/), 'Entite deplacee, repli prevu');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revenir à cette version' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ to_version: '2.0.0', reason: 'regression constatee', force_entities: { reason: 'Entite deplacee, repli prevu' } });
    expect(await screen.findByText(/Demandez à un relecteur d'approuver la demande/)).toBeInTheDocument();
    // le forcable est retenu et la case est pre-remplie par la demande
    await userEvent.click(screen.getAllByRole('button', { name: 'Revenir à cette version' })[0]);
    dialog = await screen.findByRole('dialog', { name: 'Revenir à cette version' });
    expect(within(dialog).getByRole('checkbox', { name: /Forcer/ })).toBeChecked();
    expect(within(dialog).getByLabelText(/Motif du forçage/)).toHaveValue(FR.reason);
    // l'approbation d'un retour arriere force ne propose que « Approuver »
    await userEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Relire la demande de forçage' })[0]);
    const review = await screen.findByRole('dialog', { name: 'Relecture vétérinaire' });
    expect(within(review).queryByRole('radio', { name: /Refuser/ })).not.toBeInTheDocument();
  });

  it('m5 : le retour arriere n\'est pas propose sans le role publieur', async () => {
    setTransport(over((method, url) => (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200') ? json(200, { ...draft(), status: 'retire', force_request: null }) : null)));
    open('u-jeanmarc', 'v-porcin-200', 'protocoles');
    await screen.findAllByRole('button', { name: 'Nouveau brouillon' });
    expect(screen.queryByRole('button', { name: 'Revenir à cette version' })).not.toBeInTheDocument();
  });

  it('nouveau brouillon : numero propose par le serveur, refus affiche sous le champ', async () => {
    const bodies: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'publie', force_request: null });
        if (method === 'POST' && url.endsWith('/versions')) {
          bodies.push(body);
          return json(422, { error: { code: 'VALIDATION_ERROR', message: 'Version refusée', fields: { version: 'doit être supérieure à 1.4.0 (versions de la base et source du dépôt 1.4.0)' } } });
        }
        return null;
      }),
    );
    open('u-jeanmarc', 'v-porcin-200', 'protocoles');
    await userEvent.click(await screen.findByRole('button', { name: 'Nouveau brouillon' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau brouillon' });
    expect(within(dialog).getByText(/source du dépôt comprise/)).toBeInTheDocument();
    const field = within(dialog).getByLabelText(/Numéro de version/);
    await userEvent.type(field, '1.0');
    expect(within(dialog).getByRole('button', { name: 'Créer le brouillon' })).toBeDisabled();
    expect(field).toHaveAccessibleDescription(/Forme attendue/);
    await userEvent.clear(field);
    await userEvent.type(field, '1.0.0');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/source du dépôt 1.4.0/);
    expect(field).toHaveAccessibleDescription(/source du dépôt 1.4.0/);
    expect(bodies[0]).toEqual({ version: '1.0.0' });
    await expectNoSeriousViolations(dialog);
  });
});

describe('studio : saisie des entites conservee entre sections (m3) et focus des fleches (m2)', () => {
  it('une entite incomplete survit au changement de section', async () => {
    setTransport(mockTransport);
    open('u-jeanmarc', 'v-porcin-200', 'metadonnees');
    await userEvent.click(await screen.findByRole('button', { name: "Ajouter l'entité batch" }, { timeout: 5000 }));
    expect(screen.getAllByLabelText('Espèce')).toHaveLength(2);
    await userEvent.click(screen.getByRole('link', { name: /Protocoles/ }));
    await screen.findByRole('heading', { name: /Porcelets/ }, { timeout: 5000 });
    await userEvent.click(screen.getByRole('link', { name: /Métadonnées/ }));
    expect(await screen.findAllByLabelText('Espèce')).toHaveLength(2);
  });

  it('le focus suit l\'alias deplace', async () => {
    const content = { pack: 'f', version: '1.0.0', level: 'filiere', objects: [], speculations: ['a', 'b', 'c'], entities: {} } as PackContent;
    function Harness() {
      const [c, setC] = useState(content);
      return (
        <MetadataEditor
          content={c}
          editable
          update={(fn) =>
            setC((p) => {
              const n = structuredClone(p);
              fn(n);
              return n;
            })
          }
          species={[]}
          diseases={[]}
          i18n={{}}
          errors={[]}
        />
      );
    }
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Descendre la spéculation a' }));
    expect(screen.getByLabelText('Spéculation 2')).toHaveValue('a');
    expect(screen.getByRole('button', { name: 'Descendre la spéculation a' })).toHaveFocus();
  });
});

describe('forcage : demande d\'une autre personne (c2) et saisie en cours (c3)', () => {
  it('c2 : la demande d\'un autre est lue en lecture seule, case vide, motif vide', async () => {
    setTransport(
      over((method, url) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...draft(), status: 'teste', force_request: FR_OTHER });
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { errors: [FORCIBLE], forcible: [FORCIBLE] });
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Publier la version' });
    expect(await within(dialog).findByRole('region', { name: 'Demande de forçage' })).toHaveTextContent(FR_OTHER.reason);
    const box = within(dialog).getByRole('checkbox', { name: /Forcer/ });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(within(dialog).getByLabelText(/Motif du forçage/)).toHaveValue('');
  });

  it('c3 : un rechargement de la demande n\'ecrase pas le motif en cours de saisie', () => {
    const { result, rerender } = renderHook(({ fr }: { fr: ForceRequestView | null }) => useForce(true, fr, [FORCIBLE], 'u-super'), { initialProps: { fr: null as ForceRequestView | null } });
    act(() => result.current.setValue({ on: true, reason: 'motif en cours de saisie' }));
    rerender({ fr: { ...FR, reason: 'un autre motif recharge' } });
    expect(result.current.value).toEqual({ on: true, reason: 'motif en cours de saisie' });
    expect(result.current.theirs).toBeNull();
    rerender({ fr: FR_OTHER });
    expect(result.current.theirs).toEqual(FR_OTHER);
  });
});

describe('i18n du studio (c6)', () => {
  it('fr et en portent exactement les memes cles et les memes variables', () => {
    expect(Object.keys(STUDIO_EN).sort()).toEqual(Object.keys(STUDIO_FR).sort());
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(STUDIO_FR)) expect(vars(STUDIO_EN[k]), k).toEqual(vars(STUDIO_FR[k]));
    for (const k of Object.keys(STUDIO_FR)) expect(STUDIO_EN[k].trim(), k).not.toBe('');
  });
  it('force.approved dit la meme chose dans les deux langues : approuvee par un relecteur', () => {
    expect(STUDIO_FR['force.approved']).toMatch(/approuvée par un relecteur/);
    expect(STUDIO_EN['force.approved']).toMatch(/approved by a reviewer/);
  });
});
