import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError, setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import type { ForceRequestView, PackContent } from '../api/types';
import { versions } from '../mocks/db';
import { mockTransport } from '../mocks/server';
import { expectNoSeriousViolations } from '../test/a11y';
import { renderApp } from '../test/utils';
import { ForceBox, ForceRequestPanel, forcibleOf, forceRequestOf, subjectsText, validForceReason } from './Force';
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

const FR: ForceRequestView = { reason: 'Entite dog deplacee vers filiere.b', subjects: { dog: 41, batch: 2 }, requested_by: 'u-jeanmarc', at: '2026-11-29T10:00:00Z' };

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
    expect(subjectsText({ dog: 41 })).toBe('41 dog');
  });
});

describe('composants', () => {
  it('ForceRequestPanel : motif, sujets par type, demandeur, date, et le libelle de l\'approbation posterieure', async () => {
    const { container } = render(<ForceRequestPanel request={FR} meId="u-autre" />);
    expect(screen.getByText(/Entite dog deplacee vers filiere.b/)).toBeInTheDocument();
    expect(screen.getByText(/41 dog, 2 batch/)).toBeInTheDocument();
    expect(screen.getByText('u-jeanmarc')).toBeInTheDocument();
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
      <MetadataEditor content={content} editable update={update} species={[]} diseases={[]} i18n={{}} errors={[{ path: 'timezone', message: 'fuseau inconnu du runtime' }]} warnings={[{ path: 'timezone', message: 'avertissement fuseau' }]} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Fuseau inconnu/);
    expect(screen.getByText('fuseau inconnu du runtime')).toBeInTheDocument();
    expect(screen.getByText('avertissement fuseau')).toBeInTheDocument();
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
    render(<MetadataEditor content={{ pack: 'o', version: '1.0.0', level: 'org', objects: [] }} editable update={vi.fn()} species={[]} diseases={[]} i18n={{}} errors={[]} warnings={[]} />);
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
      return <MetadataEditor content={content} editable update={update} species={['sp1', 'sp2']} diseases={['m1']} i18n={{ sp1: 'Espece un' }} errors={[]} warnings={[]} />;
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
    render(<MetadataEditor content={{ pack: 'f', version: '1.0.0', level: 'filiere', objects: [], speculations: [], entities: {} }} editable={false} update={vi.fn()} species={[]} diseases={[]} i18n={{}} errors={[]} warnings={[]} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/Aucune spéculation/)).toBeInTheDocument();
    expect(screen.getByText(/n'en fournit pas/)).toBeInTheDocument();
  });
});

describe('studio : editeur de metadonnees dans l\'espace de travail', () => {
  it('enregistre la liste ordonnee par PATCH (contenu complet) et affiche erreurs et avertissements', async () => {
    setTransport(
      over((method, url) => {
        if (method === 'POST' && url.endsWith('/validate')) return json(200, { errors: [{ path: 'speculations[0]', message: 'alias porcin deja declare par filiere.x' }], warnings: [{ path: 'entities.animal', message: 'entite deja fournie par un autre pack' }] });
        return null;
      }),
    );
    const { container } = open('u-jeanmarc', 'v-porcin-200', 'metadonnees');
    expect(await screen.findByRole('heading', { name: 'Spéculations' })).toBeInTheDocument();
    expect(screen.getByLabelText('Spéculation 1 (canonique)')).toHaveValue('porcin');
    const meta = screen.getByRole('heading', { name: 'Entités' }).closest('section')!;
    await waitFor(() => expect(within(meta).getByText('entite deja fournie par un autre pack')).toBeInTheDocument());
    expect(screen.getByText('alias porcin deja declare par filiere.x', { selector: 'li.tone-crit' })).toBeInTheDocument();
    // les especes proposees viennent de la pile (species_profile du socle)
    await waitFor(() => expect(within(meta).getByRole('option', { name: /lapin/ })).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Ajouter une spéculation' }));
    await userEvent.type(screen.getByLabelText('Spéculation 2'), ' Truie ');
    await userEvent.tab();
    expect(screen.getByLabelText('Spéculation 2')).toHaveValue('truie');
    await waitFor(() => expect(versions.find((v) => v.id === 'v-porcin-200')!.content.speculations).toEqual(['porcin', 'truie']), { timeout: 4000 });
    expect(versions.find((v) => v.id === 'v-porcin-200')!.content.objects.length).toBeGreaterThan(5);
    await expectNoSeriousViolations(container);
  });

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

describe('studio : demande de forcage et approbation (RG-PAR-04, contre-revue v11 M1)', () => {
  it('relecture : la demande est affichee AVANT le bouton Approuver', async () => {
    setTransport(
      over((method, url) => {
        if (method === 'GET' && url.endsWith('/studio/versions/v-org-030')) {
          const v = versions.find((x) => x.id === 'v-org-030')!;
          return json(200, { ...v, force_request: FR });
        }
        return null;
      }),
    );
    open('u-mbarga', 'v-org-030', 'protocoles');
    const btns = await screen.findAllByRole('button', { name: 'Relire et décider' });
    await userEvent.click(btns[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Relecture vétérinaire' });
    const panel = within(dialog).getByRole('region', { name: 'Demande de forçage' });
    const approve = within(dialog).getByRole('button', { name: 'Approuver' });
    expect(panel.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel).toHaveTextContent(/41 dog, 2 batch/);
    expect(panel).toHaveTextContent(/Seule une approbation donnée après cette demande/);
    await expectNoSeriousViolations(dialog);
  });

  it('publication forcee : motif envoye dans force_entities ; le 422 RG-PAR-04 affiche la demande enregistree', async () => {
    const sent: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        const v = versions.find((x) => x.id === 'v-porcin-200')!;
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...v, status: 'teste', force_request: null });
        if (method === 'POST' && url.endsWith('/validate')) {
          return json(200, { errors: [{ path: 'entities.animal', message: "type d'entite animal retire alors que 41 sujet(s) en dependent" }], forcible: [{ path: 'entities.animal', message: "type d'entite animal retire alors que 41 sujet(s) en dependent" }], forced_counts: { animal: 41 } });
        }
        if (method === 'POST' && url.endsWith('/publish')) {
          sent.push(body);
          return json(422, { error: { code: 'BUSINESS_RULE', message: 'Une autre personne doit approuver le forçage.', details: { rule: 'RG-PAR-04', force_request: FR } } });
        }
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Publier la version' });
    const publish = within(dialog).getByRole('button', { name: /Publier à/ });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Forcer/ }));
    expect(publish).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/Motif du forçage/), 'Entite deplacee, sujets repris par le repli');
    expect(publish).toBeEnabled();
    await userEvent.click(publish);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ rollout_pct: 10, force_entities: { reason: 'Entite deplacee, sujets repris par le repli' } });
    const notice = await screen.findByText(/Votre demande de forçage est enregistrée/);
    expect(notice.closest('[role="alert"]')).toHaveTextContent(/41 dog, 2 batch/);
  });

  it('publication sans forcage : pas de force_entities dans la requete', async () => {
    const sent: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        const v = versions.find((x) => x.id === 'v-porcin-200')!;
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...v, status: 'teste', force_request: null });
        if (method === 'POST' && url.endsWith('/publish')) {
          sent.push(body);
          return json(422, { error: { code: 'BUSINESS_RULE', message: 'Erreurs de validation', details: { rule: 'RG-PAR-01', forcible: [{ path: 'entities.animal', message: 'retire' }] } } });
        }
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Publier' }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Publier la version' });
    await userEvent.click(within(dialog).getByRole('button', { name: /Publier à/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty('force_entities');
    // le 422 RG-PAR-01 porte `forcible` : la case apparait
    expect(await within(dialog).findByRole('checkbox', { name: /Forcer/ })).toBeInTheDocument();
  });

  it('retour arriere force : raison + motif, et la demande est affichee au refus', async () => {
    const sent: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        const v = versions.find((x) => x.id === 'v-porcin-200')!;
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...v, status: 'retire', force_request: FR });
        if (method === 'POST' && url.endsWith('/rollback')) {
          sent.push(body);
          return json(422, { error: { code: 'BUSINESS_RULE', message: 'Approbation requise', details: { rule: 'RG-PAR-04', forcible: [{ path: 'entities.animal', message: 'retire' }], force_request: FR } } });
        }
        return null;
      }),
    );
    open('u-super', 'v-porcin-200', 'protocoles');
    await userEvent.click(await screen.findByRole('button', { name: 'Revenir à cette version' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revenir à cette version' });
    await userEvent.type(within(dialog).getByLabelText('Raison du retour arrière'), 'regression constatee');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revenir à cette version' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ to_version: '2.0.0', reason: 'regression constatee' });
    expect(await screen.findByText(/Votre demande de forçage est enregistrée/)).toBeInTheDocument();
    // l'approbation d'un retour arriere force ne propose que « Approuver »
    await userEvent.click(screen.getAllByRole('button', { name: 'Relire la demande de forçage' })[0]);
    const review = await screen.findByRole('dialog', { name: 'Relecture vétérinaire' });
    expect(within(review).queryByRole('radio', { name: /Refuser/ })).not.toBeInTheDocument();
  });

  it('nouveau brouillon : numero propose par le serveur, refus affiche sous le champ', async () => {
    const bodies: unknown[] = [];
    setTransport(
      over((method, url, body) => {
        const v = versions.find((x) => x.id === 'v-porcin-200')!;
        if (method === 'GET' && url.endsWith('/studio/versions/v-porcin-200')) return json(200, { ...v, status: 'publie', force_request: null });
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
    await userEvent.type(within(dialog).getByLabelText(/Numéro de version/), '1.0');
    expect(within(dialog).getByRole('button', { name: 'Créer le brouillon' })).toBeDisabled();
    await userEvent.clear(within(dialog).getByLabelText(/Numéro de version/));
    await userEvent.type(within(dialog).getByLabelText(/Numéro de version/), '1.0.0');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Créer le brouillon' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/source du dépôt 1.4.0/);
    expect(bodies[0]).toEqual({ version: '1.0.0' });
    await expectNoSeriousViolations(dialog);
  });
});
