import { writeFileSync } from 'node:fs';
const out = process.argv[2];
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const json = (schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const ERR = (codes, description) => ({ description, content: { 'application/json': { schema: ref('Error') } }, 'x-error-codes': codes });
const std = (extra = {}) => ({
  401: ERR(['UNAUTHENTICATED'], 'Jeton absent ou invalide'),
  403: ERR(['FORBIDDEN', 'PARC-ROLE'], 'Role insuffisant dans une portee visible'),
  404: ERR(['NOT_FOUND'], "Ressource inexistante OU d'une autre Structure, reponse identique (SEC-PARC-02, Q-PARC-SEC-12)"),
  422: ERR(['VALIDATION_ERROR'], 'Entree invalide (whitelist, forbidNonWhitelisted)'),
  429: { description: 'Trop de requetes', headers: { 'Retry-After': { schema: { type: 'integer' } } }, content: { 'application/json': { schema: ref('Error') } }, 'x-error-codes': ['RATE_LIMITED'] },
  ...extra,
});
const uuid = { type: 'string', format: 'uuid' };
const date = { type: 'string', format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const instant = { type: 'string', format: 'date-time', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$' };
const snake = { type: 'string', pattern: '^[a-z0-9_]{1,50}$' };
const semver = { type: 'string', pattern: '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$' };
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const p = (name, schema, required = true, where = 'path', description) => ({ name, in: where, required, schema, ...(description ? { description } : {}) });
const q = (name, schema, description) => p(name, schema, false, 'query', description);
const cursor = [q('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }), q('cursor', { type: 'string', maxLength: 200 })];
const page = (item) => ({ type: 'object', required: ['data', 'next_cursor'], additionalProperties: false, properties: { data: { type: 'array', items: item }, next_cursor: { type: ['string', 'null'] } } });
const body = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const op = (id, summary, o) => ({ operationId: id, summary, security: [{ bearer: [] }], ...o });

const STATUSES = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];
const ACTIONS = ['soumettre', 'valider', 'refuser', 'renvoyer', 'publier', 'archiver', 'suspendre', 'lever_suspension', 'retour_arriere'];
const TASK_STATUSES = ['a_venir', 'en_cours', 'reportee', 'realisee_dans_les_delais', 'realisee_hors_delais', 'non_realisee', 'annulee', 'sans_objet'];
const REASONS = ['lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire', 'meteo', 'deja_fait_ailleurs', 'erreur_de_saisie', 'autre'];

const schemas = {
  Error: { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message'], additionalProperties: false, properties: {
    code: { type: 'string' }, message: { type: 'string' }, fields: { type: 'object', additionalProperties: { type: 'string' } },
    details: { type: 'object', additionalProperties: true, properties: { rule: { type: 'string' }, issues: { type: 'array', items: ref('Issue') }, reason: { type: 'string' }, current_value: true } } } } } },
  Money: { type: 'object', required: ['amount_minor', 'currency'], additionalProperties: false, properties: { amount_minor: { type: 'integer' }, currency: { type: 'string', pattern: '^[A-Z]{3}$' } } },
  Issue: { type: 'object', required: ['path', 'code', 'message'], additionalProperties: false, properties: { path: { type: 'string' }, code: { type: 'string' }, message: { type: 'string', maxLength: 2000 } } },
  ParcoursDocument: { $ref: '../../packages/params/schemas/parcours.schema.json', description: 'Document de saisie (schema du depot).' },
  Attestation: { type: 'object', required: ['validator_display', 'quality', 'validated_at', 'content_hash'], additionalProperties: false,
    description: "Bloc d'attestation experte ecrit par le serveur a la validation et signe avec le contenu (SEC-PARC-11, 18). Nom et qualite distribues aux fermes avec l'accord de l'expert ; jamais le numero du justificatif (D-17 P-12).",
    properties: { validator_display: { oneOf: [{ type: 'string', maxLength: 120 }, { type: 'null' }], description: "Nom du validateur, seulement avec son accord de diffusion ; null sinon : l'application affiche alors la qualite seule (« Valide par un veterinaire », D-17 P-13)." }, quality: { enum: ['veterinaire', 'zootechnicien'] }, validated_at: instant, content_hash: hash } },
  ParcoursSummary: { type: 'object', required: ['id', 'code', 'level', 'speculation', 'mode', 'title', 'published_version', 'open_version', 'updated_at'], additionalProperties: false, properties: {
    id: uuid, code: snake, level: { enum: ['global', 'org'] }, organisation_id: { ...uuid, description: 'Niveau org seulement ; jamais celui d une autre Structure (404).' },
    speculation: snake, subject_type: { enum: ['batch', 'dog', 'animal'] }, mode: { enum: ['nouveau', 'surcharge', 'copie', 'duplication'] }, title: { type: 'string', maxLength: 200 },
    published_version: { oneOf: [semver, { type: 'null' }] }, open_version: { oneOf: [{ type: 'object', required: ['id', 'version', 'status'], properties: { id: uuid, version: semver, status: { enum: STATUSES } } }, { type: 'null' }] },
    suspended: { type: 'boolean' }, base_incompatible: { type: 'boolean' }, updated_at: instant } },
  ParcoursVersionView: { type: 'object', required: ['id', 'parcours_id', 'version', 'status', 'content', 'content_hash', 'author_id', 'editors', 'markers', 'created_at'], additionalProperties: false, properties: {
    id: uuid, parcours_id: uuid, version: semver, status: { enum: STATUSES }, suspended: { type: 'boolean' },
    content: ref('ParcoursDocument'), content_hash: hash, author_id: { oneOf: [uuid, { type: 'null' }] }, editors: { type: 'array', items: uuid, description: 'Toute personne ayant ecrit cette version (import compris, SEC-PARC-10).' },
    markers: { type: 'integer', minimum: 0, description: 'Nombre de marques a_valider restantes.' },
    attestation: { oneOf: [ref('Attestation'), { type: 'null' }] }, stamp: { type: 'string', description: 'global:<code>@<v>[+org:<code>@<v>]' },
    upgrade: { enum: ['nouveaux_lots', 'proposee', 'imposee_sanitaire'] }, changelog: { type: ['string', 'null'], maxLength: 2000 },
    published_at: { oneOf: [instant, { type: 'null' }] }, archived_at: { oneOf: [instant, { type: 'null' }] }, created_at: instant,
    allowed_actions: { type: 'array', items: { enum: ACTIONS }, description: "Actions permises a l'appelant maintenant (aide a l'ecran ; le serveur revalide toujours)." } } },
  ValidationResult: { type: 'object', required: ['valid', 'errors', 'warnings'], additionalProperties: false, properties: { valid: { type: 'boolean' }, errors: { type: 'array', items: ref('Issue') }, warnings: { type: 'array', items: ref('Issue') } } },
  CreateParcoursDto: { type: 'object', required: ['id', 'level', 'mode', 'code', 'title'], additionalProperties: false, properties: {
    id: { ...uuid, description: 'Cree par le client ; rejouer le meme corps rend la meme ressource (idempotent).' }, version_id: { ...uuid, description: 'Identifiant du premier brouillon (cree par le client).' },
    level: { enum: ['global', 'org'] }, organisation_id: uuid, mode: { enum: ['nouveau', 'surcharge', 'copie', 'duplication'] },
    code: snake, title: { type: 'string', minLength: 3, maxLength: 200 }, speculation: snake,
    source_version_id: { ...uuid, description: "surcharge, copie, duplication : version source lisible par l'appelant (sinon 404, SEC-PARC-44). La copie est un brouillon sans attestation, marques et provenance conservees, derived_from pose par le serveur." },
    content: ref('ParcoursDocument') },
    description: 'nouveau : content requis ; surcharge : level org, meme code que la source globale publiee ; copie et duplication : nouveau code ; level org : organisation_id de la Structure de l appelant.' },
  NewVersionDto: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: uuid, version: semver, changelog: { type: 'string', maxLength: 2000 } } },
  PatchVersionDto: { type: 'object', required: ['content', 'expected_content_hash'], additionalProperties: false, properties: {
    content: ref('ParcoursDocument'), expected_content_hash: { ...hash, description: 'Empreinte du contenu lu : 409 PARC-EMPREINTE si un autre editeur a ecrit entre-temps.' }, changelog: { type: 'string', maxLength: 2000 } } },
  TransitionDto: { type: 'object', required: ['action', 'content_hash'], additionalProperties: false, properties: {
    action: { enum: ACTIONS }, content_hash: { ...hash, description: "Empreinte du contenu sur lequel l'acteur agit (valider, publier : SEC-PARC-11)." },
    comment: { type: 'string', maxLength: 4000 }, reason: { type: 'string', minLength: 10, maxLength: 1000, description: 'Obligatoire pour refuser, renvoyer, archiver, suspendre, retour_arriere.' },
    acknowledged_markers: { oneOf: [{ const: 'tous' }, { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 5000 }], description: "valider : marques a_valider effacees par l'expert (element par element ou toutes) ; chaque effacement est journalise (SEC-PARC-23)." },
    to_version_id: { ...uuid, description: 'retour_arriere : version deja publiee, signee et attestee (SEC-PARC-14).' },
    upgrade: { enum: ['nouveaux_lots', 'proposee', 'imposee_sanitaire'], description: 'publier : effet sur les lots en cours (ADR-023 point 11).' } } },
  TransitionRecord: { type: 'object', required: ['id', 'version_id', 'action', 'from', 'to', 'actor_id', 'actor_roles', 'at', 'content_hash_before', 'content_hash_after'], additionalProperties: false, properties: {
    id: uuid, version_id: uuid, action: { enum: [...ACTIONS, 'creer', 'editer', 'importer'] }, from: { oneOf: [{ enum: STATUSES }, { type: 'null' }] }, to: { enum: STATUSES },
    actor_id: uuid, actor_roles: { type: 'array', items: { type: 'string' }, description: 'Roles et attestation detenus a cet instant.' }, organisation_id: { oneOf: [uuid, { type: 'null' }] },
    at: instant, reason: { type: ['string', 'null'] }, content_hash_before: { oneOf: [hash, { type: 'null' }] }, content_hash_after: hash,
    diff: { type: ['array', 'null'], description: 'RFC 6902, 64 Kio au plus ; au-dela null (contenu retrouve par la version) (SEC-PARC-16).' } } },
  DiffView: { type: 'object', required: ['from', 'to', 'operations', 'summary'], additionalProperties: false, properties: {
    from: semver, to: semver, operations: { type: 'array', items: { type: 'object', required: ['op', 'path'], properties: { op: { enum: ['add', 'remove', 'replace', 'move'] }, path: { type: 'string' }, from: { type: 'string' }, value: true } } },
    summary: { type: 'object', additionalProperties: { type: 'object', properties: { added: { type: 'array', items: snake }, removed: { type: 'array', items: snake }, changed: { type: 'array', items: snake } } }, description: 'Par liste (phases, tasks, health_steps...) : codes ajoutes, retires, modifies.' },
    sanitary_changed: { type: 'boolean', description: 'Vrai si health_steps, biosecurity ou une tache critique/sanitaire change (conditions de imposee_sanitaire).' } } },
  SimulateDto: { type: 'object', required: ['start_date', 'today', 'count', 'currency'], additionalProperties: false, properties: {
    start_date: date, start_day: { type: 'integer', minimum: -90, maximum: 3649 }, today: date, count: { type: 'integer', minimum: 1, maximum: 10000000 }, currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    journal: { type: 'array', maxItems: 500, items: ref('AdjustmentDto') }, organisation_id: uuid } },
  SimulationView: { type: 'object', required: ['phase', 'occurrences', 'budget', 'reminders', 'adjustments'], additionalProperties: false, properties: {
    phase: { type: 'object' }, occurrences: { type: 'array', items: ref('TaskOccurrence') }, budget: { type: 'object' }, reminders: { type: 'array', items: { type: 'object' } }, adjustments: { type: 'object' } } },
  ExpertAttestationDto: { type: 'object', required: ['id', 'user_id', 'quality', 'country', 'scope', 'credential_ref', 'expires_on', 'display_consent'], additionalProperties: false, properties: {
    id: uuid, user_id: uuid, quality: { enum: ['veterinaire', 'zootechnicien'] }, country: { type: 'string', pattern: '^[A-Z]{2}$' },
    scope: { enum: ['plateforme', 'organisation'] }, organisation_id: uuid,
    credential_ref: { type: 'string', minLength: 3, maxLength: 100, writeOnly: true, description: 'Numero d inscription a l Ordre ou du diplome ; seule la reference est gardee, jamais la piece ; jamais distribuee.' },
    expires_on: { ...date, description: 'Au plus 2 ans apres la verification (D-17 P-12).' }, display_consent: { type: 'boolean', description: 'Accord de l expert pour distribuer son nom et sa qualite aux fermes.' } } },
  ExpertAttestationView: { type: 'object', required: ['id', 'user_id', 'quality', 'country', 'scope', 'verified_by', 'verified_at', 'expires_on', 'status'], additionalProperties: false, properties: {
    id: uuid, user_id: uuid, quality: { enum: ['veterinaire', 'zootechnicien'] }, country: { type: 'string' }, scope: { enum: ['plateforme', 'organisation'] }, organisation_id: { oneOf: [uuid, { type: 'null' }] },
    user_name: { type: ['string', 'null'], maxLength: 120, description: 'Nom de l expert (console seulement, R-WEB02-01). Jamais le numero du justificatif.' },
    verified_by_name: { type: ['string', 'null'], maxLength: 120, description: 'Nom de l administrateur qui a verifie.' },
    organisation_name: { type: ['string', 'null'], maxLength: 200, description: 'Nom de la Structure (portee organisation), null sinon.' },
    verified_by: uuid, verified_at: instant, expires_on: date, status: { enum: ['active', 'expiree', 'retiree'] }, revoked_reason: { type: ['string', 'null'] } } },
  CatalogueEntry: { type: 'object', required: ['ref', 'stamp', 'title', 'speculation', 'subject_type', 'duration_days', 'level', 'attestation', 'content_hash'], additionalProperties: false, properties: {
    ref: { type: 'object', required: ['code', 'version_id'], properties: { code: snake, version_id: uuid, org_version_id: { oneOf: [uuid, { type: 'null' }] } } },
    stamp: { type: 'string' }, title: { type: 'string' }, summary: { type: ['string', 'null'] }, difficulte: { oneOf: [{ enum: ['facile', 'moyen', 'exigeant'] }, { type: 'null' }], description: 'Renseignee par l auteur du parcours (champ difficulte du document, D-17 P-13).' }, speculation: snake, production_type: { type: ['string', 'null'] }, subject_type: { enum: ['batch', 'dog', 'animal'] },
    duration_days: { type: 'integer' }, level: { enum: ['global', 'org'] }, anchor: { enum: ['debut', 'cible'] }, attestation: ref('Attestation'), content_hash: hash,
    budget_preview: { oneOf: [{ type: 'object', required: ['margin_per_subject', 'price_basis'], additionalProperties: false, properties: { margin_per_subject: ref('Money'), price_basis: { enum: ['prix_moyens_pays', 'prix_par_defaut', 'prix_ferme'], description: 'prix_moyens_pays : prix de l objet parcours_prices du pack PAYS de la ferme (docs/contracts/schemas/pack-objet-prix-parcours.schema.json), mention « calculee avec les prix moyens du pays » ; prix_par_defaut : sans cet objet, defauts by_currency du parcours (une devise partagee par plusieurs pays, XAF : 6 pays), mention « calculee avec des prix moyens par defaut » ; prix_ferme : prix ajustes par la ferme. Toujours affiche avec « ≈ » (D-17 P-13, contre-relecture v2 point 7). Cles i18n parcours.marge.<price_basis>.' } } }, { type: 'null' }], description: 'Marge indicative par sujet (budget, ENGINES.md §9.10) ; null si un prix manque dans la devise de la ferme.' } } },
  ManifestEntry: { type: 'object', required: ['version_id', 'stamp', 'content_hash', 'signature', 'status', 'suspended', 'reason'], additionalProperties: false, properties: {
    version_id: uuid, stamp: { type: 'string' }, content_hash: hash, signature: { type: 'string', description: 'Ed25519 (KeysService.signPack) de l enveloppe signee.' },
    status: { enum: ['publie', 'archive'] }, suspended: { type: 'boolean' }, reason: { enum: ['catalogue', 'lot_en_cours'], description: 'catalogue : publie pour une speculation de la ferme ; lot_en_cours : epinglee par un lot ouvert (archivee comprise).' } } },
  SignedParcoursEnvelope: { type: 'object', required: ['kind', 'code', 'version', 'level', 'scope_ref', 'stamp', 'attestation', 'document'], additionalProperties: false,
    description: "Contenu signe (SEC-PARC-18) : le mobile refuse une enveloppe dont la signature echoue, dont code/version/scope_ref different de l'entree du manifeste ou de la ferme, sans attestation, ou qui porte une marque a_valider (SEC-PARC-24).",
    properties: { kind: { const: 'parcours_signe' }, code: snake, version: semver, level: { enum: ['global', 'org'] }, scope_ref: { oneOf: [uuid, { type: 'null' }] },
      stamp: { type: 'string' }, derived_from: { oneOf: [{ type: 'object' }, { type: 'null' }] }, attestation: ref('Attestation'), base: { oneOf: [ref('ParcoursDocument'), { type: 'null' }], description: 'Surcharge : document global signe sur lequel elle s applique.' }, document: ref('ParcoursDocument') } },
  EnrollmentDto: { type: 'object', required: ['id', 'subject_type', 'subject_id', 'version_id', 'start_date', 'client_rev'], additionalProperties: false, properties: {
    id: uuid, subject_type: { enum: ['batch', 'dog', 'animal'] }, subject_id: uuid, version_id: uuid, org_version_id: { oneOf: [uuid, { type: 'null' }] },
    start_date: date, start_day: { type: 'integer', minimum: -90, maximum: 3649, default: 0 }, target_date: { ...date, description: 'Ancre cible : le serveur calcule start_date (startFromTarget) et refuse un ecart.' },
    parent_enrollment_id: { ...uuid, description: 'Parcours enfant (jeunes nes pendant le parcours de la mere, scission de lot).' }, client_rev: { type: 'integer', minimum: 0 } } },
  EnrollmentView: { type: 'object', required: ['id', 'farm_id', 'subject_type', 'subject_id', 'stamp', 'version_id', 'start_date', 'start_day', 'status', 'sync_version', 'updated_at'], additionalProperties: false, properties: {
    id: uuid, farm_id: uuid, subject_type: { enum: ['batch', 'dog', 'animal'] }, subject_id: uuid, stamp: { type: 'string' }, version_id: uuid, org_version_id: { oneOf: [uuid, { type: 'null' }] },
    start_date: date, start_day: { type: 'integer' }, effective_start_date: { ...date, description: 'Derive du journal (ignore en ecriture).' }, status: { enum: ['en_cours', 'clos', 'abandonne'] },
    closed_on: { oneOf: [date, { type: 'null' }] }, close_reason: { oneOf: [{ enum: REASONS }, { type: 'null' }] }, upgrade_offer: { oneOf: [{ type: 'object', properties: { version_id: uuid, stamp: { type: 'string' }, mode: { enum: ['proposee', 'imposee_sanitaire'] } } }, { type: 'null' }] },
    parent_enrollment_id: { oneOf: [uuid, { type: 'null' }] }, switched_at: { oneOf: [instant, { type: 'null' }], description: 'Derniere bascule de version (ENGINES.md §9.6 bis : realisations anterieures rattachees par code et jour).' }, first_realisation_at: { oneOf: [instant, { type: 'null' }] }, sync_version: { type: 'integer' }, updated_at: instant } },
  AdjustmentDto: { type: 'object', required: ['id', 'type', 'at'], additionalProperties: false, description: 'Entree du journal des ajustements (ENGINES.md §9.4), ajout seul.', properties: {
    id: uuid, type: { enum: ['param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert'] }, at: instant,
    code: snake, value: true, date, task: { oneOf: [snake, { type: 'object', additionalProperties: false, required: ['code', 'label'], properties: { code: { type: 'string', pattern: '^f_[a-z0-9_]{1,48}$' }, label: { type: 'string', minLength: 1, maxLength: 280, description: 'Texte brut (SEC-PARC-19, 40).' }, day: { type: 'integer' }, every_days: { type: 'integer', minimum: 1, maximum: 365 }, from_day: { type: 'integer' }, to_day: { type: 'integer' }, window: { type: 'object' }, category: snake } }] },
    before_days: { type: 'integer', minimum: 0, maximum: 365 }, after_days: { type: 'integer', minimum: 0, maximum: 365 }, target: uuid, device_id: { type: 'string', maxLength: 100 } } },
  AdjustmentView: { type: 'object', required: ['id', 'enrollment_id', 'type', 'at', 'received_at', 'actor_id', 'outcome'], additionalProperties: false, properties: {
    id: uuid, enrollment_id: uuid, type: { type: 'string' }, at: instant, received_at: instant, actor_id: uuid, payload: { type: 'object' },
    outcome: { enum: ['accepte', 'refuse'] }, reason: { type: ['string', 'null'], description: 'Raison du moteur (ENGINES.md §9.4 : inconnu, non_ajustable, verrouille_structure, type, devise, hors_bornes, fige, jalon, doublon, limite, revert_invalide, id_invalide, type_inconnu).' },
    version_hash: hash, sync_version: { type: 'integer' } } },
  TaskEntryDto: { type: 'object', required: ['id', 'key', 'state', 'at'], additionalProperties: false, description: 'Realisation, annulation ou report d une occurrence (cle stable). Entree IMMUABLE identifiee par `id` (UUID v4 du client) : POST idempotent sur id ; un meme id au contenu different -> 409 PARC-ENTREE-CONFLIT. Le serveur la range dans la ligne parcours_task_logs du jour `log_date` (x-task-log) ; aucune entree n est jamais remplacee ni supprimee : le moteur choisit l entree VALIDE au plus grand `at` (ENGINES.md §9.6 regle 5), donc une saisie invalide posterieure n efface jamais une realisation (B4).', properties: {
    id: { ...uuid, description: 'Identifiant de l entree, cree par le client.' },
    key: { type: 'string', pattern: '^[a-z0-9_]{1,50}#[0-9]{1,5}$' }, state: { enum: ['fait', 'annule', 'reporte', 'retire'], description: 'retire : retrait d une realisation erronee (motif obligatoire, ex. erreur_de_saisie), permis sur une tache critique, journalise ; ce n est pas une annulation : l occurrence redevient non faite (ENGINES.md §9.6, contre-relecture v2 point 6).' }, at: instant, done_date: date, new_date: date,
    reason: { enum: REASONS }, note: { type: 'string', maxLength: 280, description: 'Texte brut, jamais montre a une Structure (SEC-PARC-43).' },
    value: { oneOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string', maxLength: 280 }] }, link: { type: 'object', required: ['kind', 'id'], additionalProperties: false, properties: { kind: { enum: ['daily_log', 'health_event', 'weighing', 'stock_movement'] }, id: uuid } },
    proof_ref: { type: 'string', maxLength: 200, description: 'Reference d une photo de preuve (facultative) : compressee a 300 Ko au plus sur le telephone, envoyee au retour du reseau (jamais bloquante pour la saisie), conservee 2 ans puis purgee (D-17 P-13 ; x-media).' },
    window_snapshot: { type: 'object', required: ['start', 'end', 'due'], additionalProperties: false, properties: { start: date, end: date, due: date }, description: 'Fenetre en vigueur a la saisie. Le serveur la RECALCULE a la reception (moteur, journal rejoue jusqu a at) et remplace celle du client (revue v2 point 11) ; received_at et l ecart a at sont journalises.' } } },
  TaskLogRow: { type: 'object', required: ['id', 'farm_id', 'enrollment_id', 'log_date', 'entries', 'sync_version'], additionalProperties: false,
    description: 'Ligne synchronisee parcours_task_logs (x-task-log). `id` DETERMINISTE = UUID v5 (espace x-task-log.namespace, nom `<enrollment_id>/<log_date>`) : deux telephones hors ligne le meme jour produisent la meme ligne, fusionnee par union des entrees (jamais de violation d unicite). Le serveur refuse (422 PARC-ID-LIGNE) un id qui n est pas celui-la.',
    properties: { id: uuid, farm_id: uuid, enrollment_id: uuid, log_date: date,
      entries: { type: 'object', maxProperties: 2000, propertyNames: { pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' }, additionalProperties: ref('TaskEntryDto'), description: 'Entrees par id d entree (union a la fusion ; une entree deja presente garde son contenu, un conflit est journalise).' },
      sync_version: { type: 'integer' }, client_rev: { type: 'integer' } } },
  TaskOccurrence: { type: 'object', required: ['key', 'code', 'kind', 'day', 'due_date', 'window_start', 'window_end', 'status', 'critical', 'ajuste'], properties: {
    key: { type: 'string' }, code: { type: 'string' }, n: { type: 'integer' }, kind: { enum: ['tache', 'soin', 'perso'] }, day: { type: 'integer' }, due_date: date, window_start: date, window_end: date,
    phase: { type: ['string', 'null'] }, critical: { type: 'boolean' }, category: { type: 'string' }, reminder: { enum: ['aucun', 'app', 'externe', 'protocole'] }, ajuste: { type: 'boolean' },
    status: { enum: TASK_STATUSES }, reason: { type: 'string' }, done_date: date, ecart_jours: { type: 'integer' }, trop_tard: { type: 'boolean' }, reportee: { type: 'boolean' }, realisation_retiree: { type: 'boolean', description: 'Une realisation anterieure a ete retiree (etat retire).' }, rattrapable: { type: 'boolean', description: 'non_realisee seulement : vrai tant que today <= fin de fenetre + late_limit_days (sans limite : fin du parcours) (ENGINES.md §9.6, D-17 P-13).' } } },
  TasksView: { type: 'object', required: ['day0_date', 'occurrences', 'ignored_entries', 'orphans'], additionalProperties: false, properties: { day0_date: date, occurrences: { type: 'array', items: ref('TaskOccurrence') }, ignored_entries: { type: 'array', items: { type: 'object' } }, orphans: { type: 'array', items: { type: 'string' } } } },
  ExecutionReport: { type: 'object', required: ['total', 'by_status', 'on_time_bp', 'late_mean_tenths', 'critical_missed', 'grave', 'adjusted'], properties: {
    total: { type: 'integer' }, by_status: { type: 'object', required: TASK_STATUSES, additionalProperties: false, properties: Object.fromEntries(TASK_STATUSES.map((s) => [s, { type: 'integer' }])) },
    on_time_bp: { type: ['integer', 'null'] }, late_mean_tenths: { type: ['integer', 'null'] }, critical_missed: { type: 'integer' }, grave: { type: 'integer' }, adjusted: { type: 'integer' },
    by_phase: { type: 'object', additionalProperties: true }, by_category: { type: 'object', additionalProperties: true }, trend: { type: 'array', items: { type: 'object', properties: { week: date, on_time_bp: { type: ['integer', 'null'] } } } } } },
  BaselineDto: { type: 'object', required: ['id', 'speculation', 'attributes', 'period_months', 'client_rev'], additionalProperties: false,
    description: 'Situation de depart (P-8, SEC-PARC-30) : champs du formulaire farm_baseline du pack filiere seulement, aucun texte libre ; montants Money.', properties: {
    id: uuid, speculation: snake, production_type: snake, attributes: { type: 'object', additionalProperties: { oneOf: [{ type: 'number' }, ref('Money')] }, maxProperties: 30 }, period_months: { type: 'integer', minimum: 1, maximum: 36 }, client_rev: { type: 'integer', minimum: 0 } } },
  BaselineView: { type: 'object', required: ['id', 'farm_id', 'speculation', 'attributes', 'period_months', 'param_version', 'sync_version'], properties: { id: uuid, farm_id: uuid, speculation: snake, production_type: { type: ['string', 'null'] }, attributes: { type: 'object' }, period_months: { type: 'integer' }, param_version: { type: 'string' }, sync_version: { type: 'integer' } } },
  ImpactIndicator: { type: 'object', required: ['kpi', 'kind', 'direction', 'before', 'now', 'evolution'], properties: {
    kpi: snake, kind: { enum: ['nombre', 'montant'], description: 'montant : before, now, target sont des Money (entier mineur + devise), jamais un nombre (point 15).' }, direction: { enum: ['max', 'min'] },
    before: { oneOf: [{ type: 'number' }, ref('Money'), { type: 'null' }] }, now: { oneOf: [{ type: 'number' }, ref('Money'), { type: 'null' }] }, target: { oneOf: [{ type: 'number' }, ref('Money'), { type: 'null' }] },
    evolution: { enum: ['amelioration', 'stable', 'degradation', 'inconnu'] }, gap: { enum: ['atteint', 'proche', 'ecart', 'inconnu'] }, provisional: { type: 'boolean' } },
    allOf: [{ if: { properties: { kind: { const: 'montant' } }, required: ['kind'] }, then: { properties: { before: { oneOf: [ref('Money'), { type: 'null' }] }, now: { oneOf: [ref('Money'), { type: 'null' }] }, target: { oneOf: [ref('Money'), { type: 'null' }] } } }, else: { properties: { before: { type: ['number', 'null'] }, now: { type: ['number', 'null'] }, target: { type: ['number', 'null'] } } } }] },
  FarmImpactView: { type: 'object', required: ['farm_id', 'speculation', 'baseline_id', 'cycles_closed', 'indicators', 'execution'], properties: {
    farm_id: uuid, speculation: snake, baseline_id: { oneOf: [uuid, { type: 'null' }] }, cycles_closed: { type: 'integer' }, indicators: { type: 'array', items: ref('ImpactIndicator') }, execution: ref('ExecutionReport'),
    margin_per_subject: { oneOf: [{ type: 'object', properties: { before: ref('Money'), now: ref('Money') } }, { type: 'null' }] } } },
  OrgImpactCell: { type: 'object', required: ['period', 'speculation', 'parcours', 'masked', 'farms'], additionalProperties: false, properties: {
    period: { type: 'string', pattern: '^\\d{4}-(Q[1-4]|S[12])$' }, speculation: snake, parcours: { type: ['string', 'null'] }, observance_class: { enum: ['faible', 'moyenne', 'forte'], description: 'Classe de taux dans les delais (lien observance / resultats, P-10).' },
    masked: { type: 'boolean', description: 'Moins de 5 fermes consentantes distinctes, ou suppression complementaire (SEC-PARC-31) ; aucune valeur alors.' },
    farms: { oneOf: [{ type: 'integer', minimum: 5 }, { type: 'null' }] }, indicators: { oneOf: [{ type: 'array', items: ref('ImpactIndicator') }, { type: 'null' }] }, on_time_bp: { type: ['integer', 'null'] } },
    allOf: [{ if: { properties: { masked: { const: true } }, required: ['masked'] }, then: { required: ['indicators', 'on_time_bp'], properties: { farms: { type: 'null' }, indicators: { type: 'null' }, on_time_bp: { type: 'null' } } }, else: { required: ['indicators', 'on_time_bp'], properties: { farms: { type: 'integer', minimum: 5 } } } }],
    description: 'Point 14 : masquee -> aucune valeur (farms, indicators, on_time_bp nuls) ; publiee -> au moins 5 fermes.' },
  OrgImpactView: { type: 'object', required: ['organisation_id', 'k_min', 'generated_at', 'cells'], additionalProperties: false, properties: { organisation_id: uuid, k_min: { const: 5 }, generated_at: instant, cells: { type: 'array', items: ref('OrgImpactCell') } } },
  OrgAdjustmentsView: { type: 'object', required: ['organisation_id', 'k_min', 'aggregate', 'by_farm'], additionalProperties: false, properties: {
    organisation_id: uuid, k_min: { const: 5 }, aggregate: { type: 'array', items: { type: 'object', required: ['param', 'farms', 'masked', 'median', 'share_adjusted_bp'], additionalProperties: false, properties: { param: snake, farms: { oneOf: [{ type: 'integer', minimum: 5 }, { type: 'null' }] }, masked: { type: 'boolean' }, median: { oneOf: [{ type: 'number' }, ref('Money'), { type: 'null' }], description: 'Mediane des valeurs ajustees ; Money pour un parametre money (point 15).' }, share_adjusted_bp: { type: ['integer', 'null'] } },
      allOf: [{ if: { properties: { masked: { const: true } }, required: ['masked'] }, then: { properties: { farms: { type: 'null' }, median: { type: 'null' }, share_adjusted_bp: { type: 'null' } } }, else: { properties: { farms: { type: 'integer', minimum: 5 } } } }] } },
    by_farm: { type: 'array', description: 'Seulement les fermes sous partage_organisation en vigueur (agent : son farmer_scope) ; jamais les textes libres (motifs, taches personnelles).', items: { type: 'object', required: ['farm_id', 'adjusted_params'], properties: { farm_id: uuid, adjusted_params: { type: 'array', items: snake }, reminders_off: { type: 'integer' }, personal_tasks: { type: 'integer' } } } } } },
};
schemas.AdjustmentDto.properties.date = date;

const SV = p('versionId', uuid); const SP = p('parcoursId', uuid); const FARM = p('farmId', uuid); const ENR = p('enrollmentId', uuid); const ORG = p('orgId', uuid);
const STUDIO_ROLES = ['param_author', 'param_publisher', 'expert_elevage', 'admin_structure', 'expert_structure'];
const paths = {
  '/v1/studio/parcours': {
    get: op('ParcoursStudio_list', 'Parcours visibles dans la portee de l appelant', { parameters: [q('level', { enum: ['global', 'org'] }), q('speculation', snake), q('status', { enum: STATUSES }), ...cursor], 'x-roles': STUDIO_ROLES, 'x-scope': 'global : roles de plateforme ; org : sa Structure seulement', responses: { 200: json(page(ref('ParcoursSummary'))), ...std() } }),
    post: op('ParcoursStudio_create', 'Creer, deriver (surcharge ou copie) ou dupliquer un parcours (premier brouillon)', { requestBody: body(ref('CreateParcoursDto')), 'x-roles': ['param_author', 'param_publisher', 'admin_structure'], 'x-scope': 'level global : roles de plateforme ; level org : admin de cette Structure', 'x-rate-limit': 'StudioRunThrottlerGuard + par utilisateur et par Structure (SEC-PARC-21)', responses: { 201: json(ref('ParcoursVersionView'), 'Cree (ou meme ressource si rejoue)'), 409: ERR(['PARC-CODE-PRIS'], 'Code deja pris dans cette portee'), ...std({ 413: ERR(['PARC-TAILLE'], 'Contenu > 256 Kio (SEC-PARC-20)'), 422: ERR(['VALIDATION_ERROR', 'PARC-PROVENANCE', 'PARC-SOURCE-INTERDITE', 'PARC-BASE-INCOMPATIBLE'], 'Entree invalide') }) } }),
  },
  '/v1/studio/parcours/{parcoursId}': { get: op('ParcoursStudio_get', 'Parcours et ses versions', { parameters: [SP], 'x-roles': STUDIO_ROLES, responses: { 200: json({ type: 'object', required: ['parcours', 'versions'], properties: { parcours: ref('ParcoursSummary'), versions: { type: 'array', items: ref('ParcoursVersionView') } } }), ...std() } }) },
  '/v1/studio/parcours/{parcoursId}/versions': { post: op('ParcoursStudio_newVersion', 'Nouveau brouillon depuis la version publiee (sinon la plus haute archivee)', { parameters: [SP], requestBody: body(ref('NewVersionDto')), 'x-roles': ['param_author', 'param_publisher', 'admin_structure'], responses: { 201: json(ref('ParcoursVersionView')), 409: ERR(['PARC-BROUILLON-OUVERT'], 'Un brouillon ou une revision est deja ouvert'), ...std({ 422: ERR(['VALIDATION_ERROR', 'PARC-VERSION'], 'Version non strictement superieure a toutes les versions') }) } }) },
  '/v1/studio/parcours/{parcoursId}/diff': { get: op('ParcoursStudio_diff', 'Diff entre deux versions lisibles par l appelant', { parameters: [SP, p('from', semver, true, 'query'), p('to', semver, true, 'query')], 'x-roles': STUDIO_ROLES, responses: { 200: json(ref('DiffView')), ...std() } }) },
  '/v1/studio/parcours-versions/{versionId}': {
    get: op('ParcoursStudio_getVersion', 'Version (contenu, empreinte, attestation, actions permises)', { parameters: [SV], 'x-roles': STUDIO_ROLES, responses: { 200: json(ref('ParcoursVersionView')), ...std() } }),
    patch: op('ParcoursStudio_patchVersion', 'Editer un brouillon (contenu complet)', { parameters: [SV], requestBody: body(ref('PatchVersionDto')), 'x-roles': ['param_author', 'param_publisher', 'admin_structure'], 'x-rules': ['role et portee reverifies a chaque appel, auteur compris (SEC-PARC-05)', 'provenance et marques a_valider posees par le serveur : leur retrait ou modification est refuse (PARC-PROVENANCE, SEC-PARC-23)', 'diff RFC 6902 et empreintes ecrits dans audit_log (SEC-PARC-16)'], responses: { 200: json(ref('ParcoursVersionView')), 409: ERR(['PARC-EMPREINTE'], 'Contenu modifie par un autre editeur depuis la lecture'), ...std({ 413: ERR(['PARC-TAILLE'], 'Contenu > 256 Kio'), 422: ERR(['VALIDATION_ERROR', 'PARC-IMMUABLE', 'PARC-PROVENANCE'], 'Version hors brouillon (immuable, trigger en base, SEC-PARC-13) ou marque retiree') }) } }),
    delete: op('ParcoursStudio_deleteVersion', 'Supprimer (logiquement) un brouillon', { parameters: [SV], 'x-roles': ['param_author', 'param_publisher', 'admin_structure'], responses: { 204: { description: 'Supprime' }, ...std({ 422: ERR(['PARC-IMMUABLE'], 'Seul un brouillon se supprime') }) } }),
  },
  '/v1/studio/parcours-versions/{versionId}/validate': { post: op('ParcoursStudio_validate', 'Controles du moteur (§9.2) et du studio (§9.14) sur le document resolu', { parameters: [SV], 'x-roles': STUDIO_ROLES, 'x-rate-limit': 'StudioTestThrottlerGuard', responses: { 200: json(ref('ValidationResult')), ...std() } }) },
  '/v1/studio/parcours-versions/{versionId}/transitions': { post: op('ParcoursStudio_transition', 'Changer le statut (machine fixe x-transitions ; le client n envoie jamais un statut)', { parameters: [SV], requestBody: body(ref('TransitionDto')), 'x-roles': STUDIO_ROLES, 'x-scope': 'x-role-matrix du document', responses: { 200: json(ref('ParcoursVersionView')), 409: ERR(['PARC-EMPREINTE'], 'content_hash different du contenu en base'), ...std({ 422: ERR(['PARC-TRANSITION', 'PARC-QUATRE-YEUX', 'PARC-EXPERT-REQUIS', 'PARC-ATTESTATION', 'PARC-A-VALIDER', 'PARC-INVALIDE', 'PARC-RETOUR', 'PARC-SANITAIRE-REQUIS', 'VALIDATION_ERROR'], 'Regle metier (details.rule)') }) } }) },
  '/v1/studio/parcours-versions/{versionId}/history': { get: op('ParcoursStudio_history', 'Journal des actions de la version (creation, editions, transitions)', { parameters: [SV, ...cursor], 'x-roles': STUDIO_ROLES, responses: { 200: json(page(ref('TransitionRecord'))), ...std() } }) },
  '/v1/studio/parcours-versions/{versionId}/simulate': { post: op('ParcoursStudio_simulate', 'Simuler un lot fictif (taches, statuts, rappels, budget) avec les moteurs du serveur', { parameters: [SV], requestBody: body(ref('SimulateDto')), 'x-roles': STUDIO_ROLES, 'x-rate-limit': 'StudioRunThrottlerGuard', responses: { 200: json(ref('SimulationView')), ...std() } }) },
  '/v1/admin/expert-attestations': {
    get: op('ExpertAttestations_list', 'Attestations d expert', { parameters: [q('user_id', uuid), q('status', { enum: ['active', 'expiree', 'retiree'] }), ...cursor], 'x-roles': ['platform_admin'], responses: { 200: json(page(ref('ExpertAttestationView'))), ...std() } }),
    post: op('ExpertAttestations_create', 'Attester un expert (justificatif verifie par un platform_admin qui n est pas le beneficiaire)', { requestBody: body(ref('ExpertAttestationDto')), 'x-roles': ['platform_admin'], 'x-rules': ['attributeur != beneficiaire (PARC-AUTO-ATTRIBUTION)', 'expiration <= 2 ans', 'ligne audit_log', 'platform_admin n herite jamais du role expert (SEC-PARC-07, C-01)'], responses: { 201: json(ref('ExpertAttestationView')), ...std({ 422: ERR(['VALIDATION_ERROR', 'PARC-AUTO-ATTRIBUTION'], 'Regle metier') }) } }),
  },
  '/v1/admin/expert-attestations/{attestationId}/revoke': { post: op('ExpertAttestations_revoke', 'Retirer une attestation (fraude : versions validees suspendues, retour arriere refuse)', { parameters: [p('attestationId', uuid)], requestBody: body({ type: 'object', required: ['reason', 'fraud'], additionalProperties: false, properties: { reason: { type: 'string', minLength: 10, maxLength: 1000 }, fraud: { type: 'boolean' } } }), 'x-roles': ['platform_admin'], responses: { 200: json(ref('ExpertAttestationView')), ...std() } }) },
  '/v1/farms/{farmId}/parcours-catalogue': { get: op('FarmParcours_catalogue', 'Parcours publies proposes a la ferme (ses speculations, globaux + sa Structure active)', { parameters: [FARM, q('speculation', snake), q('subject_type', { enum: ['batch', 'dog', 'animal'] })], 'x-roles': ['proprietaire', 'membre', 'agent'], 'x-scope': 'ferme visible (agent : farmer_scope) ; Structures dont la ferme est membre active (SEC-PARC-06)', responses: { 200: json({ type: 'object', required: ['data'], properties: { data: { type: 'array', items: ref('CatalogueEntry') } } }), ...std() } }) },
  '/v1/farms/{farmId}/parcours-manifest': { get: op('FarmParcours_manifest', 'Manifeste signe : catalogue + versions epinglees par les lots ouverts (archivees comprises)', { parameters: [FARM], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json({ type: 'object', required: ['entries'], properties: { entries: { type: 'array', items: ref('ManifestEntry') } } }), ...std() } }) },
  '/v1/farms/{farmId}/parcours-documents/{versionId}': { get: op('FarmParcours_document', 'Enveloppe signee d une version presente dans le manifeste de la ferme', { parameters: [FARM, SV], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json({ type: 'object', required: ['envelope', 'signature'], properties: { envelope: ref('SignedParcoursEnvelope'), signature: { type: 'string' } } }), ...std() } }) },
  '/v1/farms/{farmId}/parcours-enrollments': {
    get: op('Enrollments_list', 'Inscriptions de la ferme', { parameters: [FARM, q('subject_type', { enum: ['batch', 'dog', 'animal'] }), q('subject_id', uuid), q('status', { enum: ['en_cours', 'clos', 'abandonne'] }), ...cursor], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json(page(ref('EnrollmentView'))), ...std() } }),
    post: op('Enrollments_create', 'Choisir un parcours a l ouverture d un lot ou d un cycle (idempotent par id)', { parameters: [FARM], requestBody: body(ref('EnrollmentDto')), 'x-roles': ['proprietaire', 'membre', 'agent'], 'x-rules': ['version publiee du catalogue de la ferme a la reception', 'type de sujet = subject.type du parcours', 'plusieurs inscriptions actives par sujet permises (cycles qui se chevauchent)'], responses: { 201: json(ref('EnrollmentView')), 200: json(ref('EnrollmentView'), 'Deja cree (rejoue)'), ...std({ 422: ERR(['VALIDATION_ERROR', 'PARC-HORS-CATALOGUE', 'PARC-SUJET', 'PARC-ANCRE'], 'Regle metier') }) } }),
  },
  '/v1/parcours-enrollments/{enrollmentId}': { get: op('Enrollments_get', 'Inscription', { parameters: [ENR], 'x-roles': ['proprietaire', 'membre', 'agent', 'veterinaire'], responses: { 200: json(ref('EnrollmentView')), ...std() } }) },
  '/v1/parcours-enrollments/{enrollmentId}/close': { post: op('Enrollments_close', 'Clore le lot sur ce parcours (taches non closes : sans_objet)', { parameters: [ENR], requestBody: body({ type: 'object', required: ['closed_on', 'reason'], additionalProperties: false, properties: { closed_on: date, reason: { enum: REASONS } } }), 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json(ref('EnrollmentView')), ...std() } }) },
  '/v1/parcours-enrollments/{enrollmentId}/upgrade': { post: op('Enrollments_upgrade', 'Accepter la nouvelle version proposee (journal rejoue sur la nouvelle version)', { parameters: [ENR], requestBody: body({ type: 'object', required: ['version_id'], additionalProperties: false, properties: { version_id: uuid } }), 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json({ type: 'object', required: ['enrollment', 'rejected'], properties: { enrollment: ref('EnrollmentView'), rejected: { type: 'array', items: { type: 'object' } } } }), ...std({ 422: ERR(['PARC-PAS-DE-PROPOSITION'], 'Aucune proposition pour cette version') }) } }) },
  '/v1/parcours-enrollments/{enrollmentId}/adjustments': {
    get: op('Adjustments_list', 'Journal des ajustements (visible par la ferme)', { parameters: [ENR, ...cursor], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json(page(ref('AdjustmentView'))), ...std() } }),
    post: op('Adjustments_create', 'Ajouter une entree au journal (jugee a la reception avec la version suivie et les verrous en vigueur)', { parameters: [ENR], requestBody: body(ref('AdjustmentDto')), 'x-roles': ['proprietaire', 'membre', 'agent'], 'x-rules': ['ENGINES.md §9.4 ; refus = 422 PARC-AJUSTEMENT avec details.reason et details.current_value ; l entree refusee est gardee au journal (outcome refuse)', 'verrou de Structure : details.reason verrouille_structure (Q-PARC-SEC-13)', 'date de demarrage figee : details.reason fige (D-17 P-12)'], responses: { 201: json(ref('AdjustmentView')), ...std({ 422: ERR(['VALIDATION_ERROR', 'PARC-AJUSTEMENT'], 'Ajustement refuse par le moteur') }) } }),
  },
  '/v1/parcours-enrollments/{enrollmentId}/tasks': { get: op('Tasks_list', 'Occurrences generees et statuts (calcul serveur, identique au mobile)', { parameters: [ENR, q('from', date), q('to', date), q('status', { enum: TASK_STATUSES })], 'x-roles': ['proprietaire', 'membre', 'agent', 'veterinaire'], responses: { 200: json(ref('TasksView')), ...std() } }) },
  '/v1/parcours-enrollments/{enrollmentId}/task-entries': { post: op('Tasks_record', 'Realiser, annuler ou reporter une occurrence', { parameters: [ENR], requestBody: body(ref('TaskEntryDto')), 'x-roles': ['proprietaire', 'membre', 'agent'], 'x-rules': ['done_date dans le futur, plus de max_backdate_days (7) avant la date metier de at, ou avant le demarrage : 422 (SEC-PARC-39, point 11)', 'report : new_date entre la date metier de at et le dernier jour du parcours (point 10)', 'window_snapshot recalcule par le serveur, received_at journalise', 'critique : ni annulation, report dans la fenetre seulement (SEC-PARC-38)', 'received_at serveur journalise avec at'], responses: { 200: json(ref('TaskOccurrence')), 409: ERR(['PARC-ENTREE-CONFLIT'], 'Meme id d entree, contenu different'), ...std({ 422: ERR(['VALIDATION_ERROR', 'PARC-REALISATION', 'PARC-ID-LIGNE'], 'Entree ignoree par le moteur (details.reason)') }) } }) },
  '/v1/parcours-enrollments/{enrollmentId}/report': { get: op('Report_enrollment', 'Rapport d execution du lot', { parameters: [ENR], 'x-roles': ['proprietaire', 'membre', 'agent', 'veterinaire'], responses: { 200: json(ref('ExecutionReport')), ...std() } }) },
  '/v1/farms/{farmId}/parcours-report': { get: op('Report_farm', 'Rapport d execution de la ferme par periode', { parameters: [FARM, p('from', date, true, 'query'), p('to', date, true, 'query'), q('speculation', snake)], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json(ref('ExecutionReport')), ...std() } }) },
  '/v1/farms/{farmId}/baselines': {
    get: op('Baselines_list', 'Situations de depart', { parameters: [FARM], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json({ type: 'object', required: ['data'], properties: { data: { type: 'array', items: ref('BaselineView') } } }), ...std() } }),
    post: op('Baselines_upsert', 'Saisir la situation de depart (formulaire farm_baseline, idempotent par id)', { parameters: [FARM], requestBody: body(ref('BaselineDto')), 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 201: json(ref('BaselineView')), ...std() } }),
  },
  '/v1/farms/{farmId}/parcours-impact': { get: op('Impact_farm', 'Apport : avant / maintenant et reel / objectif', { parameters: [FARM, p('speculation', snake, true, 'query')], 'x-roles': ['proprietaire', 'membre', 'agent'], responses: { 200: json(ref('FarmImpactView')), ...std() } }) },
  '/v1/organisations/{orgId}/parcours-impact': { get: op('Impact_org', 'Apport agrege pour la Structure (k >= 5 fermes consentantes)', { parameters: [ORG, p('period', { type: 'string', pattern: '^\\d{4}-(Q[1-4]|S[12])$' }, true, 'query'), q('speculation', snake)], 'x-roles': ['admin', 'veterinaire'], 'x-scope': 'membre actif de l organisation ; consentement partage_organisation lu a chaque calcul (SEC-PARC-32)', 'x-rules': ['periodes et filtres fixes (trimestre, semestre, speculation) ; aucune ligne par ferme ; suppression complementaire'], responses: { 200: json(ref('OrgImpactView')), ...std() } }) },
  '/v1/organisations/{orgId}/parcours-adjustments': { get: op('Adjustments_org', 'Ajustements des membres : agreges, ou par ferme sous consentement', { parameters: [ORG, q('parcours', snake), p('period', { type: 'string', pattern: '^\\d{4}-(Q[1-4]|S[12])$' }, true, 'query')], 'x-roles': ['admin', 'agent'], 'x-scope': 'agent : farmer_scope', responses: { 200: json(ref('OrgAdjustmentsView')), ...std() } }) },
};

const A = 'autorise'; const NE = 'autorise_si_non_editeur'; const F = 403; const N = 404;
const actors = ['param_author', 'param_publisher', 'expert_plateforme', 'platform_admin', 'admin_structure', 'expert_structure', 'membre_structure', 'eleveur'];
const row = (...v) => Object.fromEntries(actors.map((a, i) => [a, v[i]]));
const matrix = {
  global: {
    lire_publie: row(A, A, A, A, A, A, F, F), lire_brouillon: row(A, A, A, A, F, F, F, F), creer: row(A, A, F, F, F, F, F, F), deriver: row(F, F, F, F, A, F, F, F),
    editer: row(A, A, F, F, F, F, F, F), soumettre: row(A, A, F, F, F, F, F, F), valider: row(F, F, NE, F, F, F, F, F), refuser: row(F, A, A, F, F, F, F, F),
    publier: row(F, NE, F, F, F, F, F, F), archiver: row(F, A, F, F, F, F, F, F), retour_arriere: row(F, A, F, F, F, F, F, F), suspendre: row(F, A, A, F, F, F, F, F),
    simuler: row(A, A, A, A, F, F, F, F), dupliquer: row(A, A, F, F, A, F, F, F),
  },
  org_propre: {
    lire: row(N, N, A, N, A, A, F, N), creer: row(N, N, F, N, A, F, F, N), editer: row(N, N, F, N, A, F, F, N), soumettre: row(N, N, F, N, A, F, F, N),
    valider: row(N, N, NE, N, F, NE, F, N), refuser: row(N, N, A, N, F, A, F, N), publier: row(N, N, F, N, A, F, F, N), archiver: row(N, N, F, N, A, F, F, N),
    retour_arriere: row(N, N, F, N, A, F, F, N), suspendre: row(N, N, A, N, A, A, F, N), simuler: row(N, N, A, N, A, A, F, N), dupliquer: row(N, N, F, N, A, F, F, N),
  },
  org_autre: Object.fromEntries(['lire', 'creer', 'editer', 'soumettre', 'valider', 'refuser', 'publier', 'archiver', 'retour_arriere', 'suspendre', 'simuler', 'dupliquer'].map((k) => [k, row(N, N, k === 'lire' || k === 'valider' || k === 'refuser' || k === 'suspendre' || k === 'simuler' ? A : N, N, N, N, N, N)])),
  attestation: { attribuer: row(F, F, F, NE, F, F, F, F), retirer: row(F, F, F, A, F, F, F, F) },
};
matrix.org_autre.valider.expert_plateforme = NE;
// org_autre : l'expert de PLATEFORME valide tout parcours (SEC-PARC-08) ; tout acteur d'une autre Structure recoit 404.
const doc = {
  openapi: '3.1.0',
  info: { title: 'RecallFarm — Parcours d elevage (D-17)', version: '0.2.0', description: 'Contrat du programme Parcours : studio (statuts, versions, derivation, diff, simulation, attestations d expert), catalogue et manifeste signes, inscriptions, ajustements journalises, taches generees et realisations, rapport d execution, situation de depart, apport (ferme et Structure agregee k >= 5). Fait foi avant le code (CLAUDE.md, contrat d abord). ADR-023, ENGINES.md §9, modele de menace docs/security/modele-menace-parcours.md (SEC-PARC-01 a 44).' },
  servers: [{ url: 'https://api.recallfarm.app' }],
  paths,
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }, schemas },
  'x-transitions': [
    { from: 'brouillon', action: 'soumettre', to: 'en_revision', checks: ['zero erreur de validation'] },
    { from: 'en_revision', action: 'valider', to: 'valide', checks: ['attestation d expert active a cet instant, dans sa portee', 'validateur hors des editeurs et de l importeur', 'content_hash = contenu en base', 'marques a_valider toutes effacees par acknowledged_markers', 'zero erreur'] },
    { from: 'en_revision', action: 'refuser', to: 'brouillon', checks: ['reason'] },
    { from: 'valide', action: 'renvoyer', to: 'brouillon', checks: ['reason', 'attestation annulee'] },
    { from: 'valide', action: 'publier', to: 'publie', checks: ['attestation presente et empreinte identique', 'publieur hors des editeurs', 'aucune dispense review_required (SEC-PARC-12)', 'version publiee precedente -> archive', 'signature de l enveloppe'] },
    { from: 'publie', action: 'archiver', to: 'archive', checks: ['reason', 'lots en cours conserves'] },
    { from: 'archive', action: 'retour_arriere', to: 'publie', checks: ['version deja publiee, signee, attestee par un expert dont l attestation etait valide et non retiree pour fraude', 'reason', 'version publiee courante -> archive', 'aucune bascule silencieuse des lots'] },
    { from: 'publie', action: 'suspendre', to: 'publie', checks: ['reason', 'drapeau suspended dans le manifeste'] },
    { from: 'publie', action: 'lever_suspension', to: 'publie', checks: ['reason'] },
  ],
  'x-role-matrix': { actors, values: [A, NE, F, N], matrix, note: 'SEC-PARC-01 : refus par defaut ; une cellule absente est un defaut du contrat. platform_admin sans attestation n est jamais expert (C-01). Acteur d une autre Structure : 404 identique a une ressource inexistante.' },
  'x-task-log': { namespace: '6f1d3c2a-8b4e-5a7f-9c0d-1e2f3a4b5c6d', name: '<enrollment_id en minuscules>/<log_date>', log_date: 'done_date pour une entree fait ; sinon la date metier de at dans le fuseau du pays : serveur = fuseau du pack pays ; mobile = decalage du pays recu avec le manifeste de la ferme (utc_offset_minutes, ENGINES.md §9.4, Q-PARC-19), decalage de l appareil seulement avant tout manifeste. log_date ne sert qu a ranger : une meme occurrence peut avoir des entrees dans plusieurs lignes, le moteur les lit toutes.', post: 'POST task-entries idempotent sur id d entree ; doublon exact (meme id, meme contenu) -> 200 ; meme id, contenu different -> 409 PARC-ENTREE-CONFLIT', vector: 'packages/params/vectors/parcours.json groupe task_log_id' },
  'x-sync': {
    entities: {
      parcours_enrollments: { schema: 'EnrollmentView', push: true, pull: true, derived: ['effective_start_date', 'upgrade_offer', 'first_realisation_at', 'stamp'], indexes: ['(farm_id, sync_version)', '(subject_type, subject_id) WHERE deleted_at IS NULL', '(farm_id, status) WHERE deleted_at IS NULL', '(version_id)'] },
      parcours_adjustments: { schema: 'AdjustmentView', push: true, pull: true, append_only: true, derived: ['outcome', 'reason', 'received_at'], indexes: ['(enrollment_id, at)', '(farm_id, sync_version)'] },
      parcours_task_logs: { schema: 'TaskLogRow', push: true, pull: true, key: 'id = UUID v5 de (enrollment_id, log_date) (x-task-log) ; UNIQUE (enrollment_id, log_date)', merge: 'union des entrees par id d entree ; une entree n est jamais remplacee ni supprimee ; le moteur lit toutes les entrees de toutes les lignes du lot (B4)', indexes: ['(farm_id, sync_version)', 'UNIQUE (enrollment_id, log_date)'] },
      farm_baselines: { schema: 'BaselineView', push: true, pull: true, indexes: ['(farm_id, speculation) WHERE deleted_at IS NULL', '(farm_id, sync_version)'] },
    },
    order: ['farms', 'batches', 'dogs', 'animals', 'parcours_enrollments', 'parcours_adjustments', 'parcours_task_logs', 'farm_baselines'],
    params_manifest: 'les documents publies descendent par GET /v1/farms/{farmId}/parcours-manifest puis parcours-documents (signes), comme les packs (ENGINES.md §4.6) ; jamais par la synchro des donnees',
    server_only: ['parcours', 'parcours_versions', 'parcours_reviews', 'parcours_transitions', 'parcours_impact_snapshots', 'parcours_execution_stats', 'expert_attestations'],
  },
  'x-error-codes': {
    'PARC-ROLE': 403, 'PARC-CODE-PRIS': 409, 'PARC-BROUILLON-OUVERT': 409, 'PARC-EMPREINTE': 409, 'PARC-TAILLE': 413, 'PARC-VERSION': 422, 'PARC-IMMUABLE': 422, 'PARC-PROVENANCE': 422,
    'PARC-SOURCE-INTERDITE': 422, 'PARC-BASE-INCOMPATIBLE': 422, 'PARC-TRANSITION': 422, 'PARC-QUATRE-YEUX': 422, 'PARC-EXPERT-REQUIS': 422, 'PARC-ATTESTATION': 422, 'PARC-A-VALIDER': 422,
    'PARC-INVALIDE': 422, 'PARC-RETOUR': 422, 'PARC-SANITAIRE-REQUIS': 422, 'PARC-AUTO-ATTRIBUTION': 422, 'PARC-HORS-CATALOGUE': 422, 'PARC-SUJET': 422, 'PARC-ANCRE': 422,
    'PARC-PAS-DE-PROPOSITION': 422, 'PARC-AJUSTEMENT': 422, 'PARC-REALISATION': 422, 'PARC-ENTREE-CONFLIT': 409, 'PARC-ID-LIGNE': 422,
  },
  'x-display': {
    note: 'Libelles des statuts de tache (D-17 P-13). Ferme (mobile, web eleveur) : mots simples ; console : termes du dossier (statuts du moteur). Cles i18n task_status.<cle>, fr et en ; les statuts du moteur restent la liste fermee de TaskOccurrence.status.',
    ferme: { a_venir: 'A venir', reportee: 'Reportee', en_cours: 'A faire', realisee_dans_les_delais: 'Faite', realisee_hors_delais: 'Faite en retard', non_realisee_rattrapable: 'En retard', non_realisee: 'Pas faite', annulee: 'Annulee', sans_objet: 'Sans objet' },
    rule: 'non_realisee + rattrapable vrai -> non_realisee_rattrapable (« En retard ») ; non_realisee sinon -> « Pas faite »',
    console: 'statuts du dossier tels quels (a_venir, en_cours, realisee_dans_les_delais, realisee_hors_delais, non_realisee, annulee, sans_objet, reportee)',
    validator_without_consent: 'Valide par un veterinaire | Valide par un zootechnicien (qualite seule quand validator_display est null)',
  },
  'x-media': { proof_photo: { max_bytes: 307200, compression: 'sur le telephone, avant mise en file', upload: 'au retour du reseau, en arriere-plan, jamais bloquant pour la saisie', retention_days: 730, purge: 'apres 2 ans, la reference proof_ref reste, le media est supprime' } },
  'x-baseline': { rule: 'La situation de depart d une speculation est le formulaire `form` applies_to: farm_baseline du pack filiere de cette speculation (moteur de formulaires) : questions, types, bornes et indicateurs relies sont du CONTENU DE PACK, jamais du contrat (aucune espece ici). Chaque question accepte « Je ne sais pas » : champ absent, jamais 0. BaselineDto.attributes est valide par ce formulaire.', content: 'D-17 P-13 point 6 : le contenu volaille (5 questions de l ecran M09) est ecrit par MP-PARC-06 dans filiere.volaille (lot P2-parcours).' },
  'x-changelog': [{ version: '0.2.0', date: '2026-12-10', note: 'Revue independante v2 (B1 a B5, points 1 a 16) et D-17 P-13 (difficulte, marge indicative aux prix moyens du pays, libelles ferme, validateur sans accord, photo de preuve, situation de depart volaille).' }, { version: '0.1.0', date: '2026-12-10', note: 'Premiere version (architecte, D-17 P-1 a P-12, SEC-PARC-01 a 44).' }],
};
writeFileSync(out, JSON.stringify(doc, null, 1) + '\n');
console.log(Object.keys(paths).length, 'chemins');
