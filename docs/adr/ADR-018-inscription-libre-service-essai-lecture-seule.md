# ADR-018 — Inscription en libre service, essai porte par un pack et lecture seule

## Statut
PROPOSE — 2026-12-05 (architecte, lot P1.4). Traduit la decision PO D-11. Contrat : `docs/contracts/inscription-essai.openapi.json`
0.1.0, `docs/contracts/schemas/pack-objet-essai.schema.json`, vecteurs `packages/params/vectors/entitlements.json`.

## Contexte
Le site ne cree aucun compte (formulaire « un conseiller vous rappelle ») ; seul le mobile cree un compte par code SMS
(EF-AUT-01). La formule Decouverte est gratuite sans limite ; apres la grace, le code rend Decouverte (Q-QA-03) au lieu de la
lecture seule de RG-ABO-01. D-11 : inscription sur le site (telephone ET e-mail, codes par SMS ET e-mail), essai Pro de
5 jours tire d'un pack, puis lecture seule ; comptes Decouverte existants inclus. Volumetrie (dossier 15) : 35 700 a 50 000
comptes, ~150 inscriptions/jour, ecritures dominees par `/sync/push` (1 M de rappels/an) : la porte de lecture seule est sur
le chemin chaud (p95 < 300 ms).

## Options et decisions
| Sujet | Options ecartees | Decision |
|---|---|---|
| Preuve a l'inscription | un seul code envoye sur les deux canaux (prouve un seul canal) ; e-mail seul | **Deux codes distincts** (SMS, e-mail), les deux exiges (Q-ESSAI-03). Demande `signup_requests` identifiee par un **UUID client** (idempotence, 409 SIGNUP-IDEMPOTENCY si autre corps), codes haches, 10 min, 5 echecs par demande + verrous par numero et IP d'AuthService. |
| Anti-abus | captcha tiers (dependance, donnees envoyees hors du pays) | Limites par numero (cles OTP partagees), par adresse, par IP, **budget global de SMS d'inscription** par jour (pompage de SMS) ; numeros des seuls pays a pack publie. **Un essai par numero ET par e-mail** : table `trial_grants` d'empreintes HMAC (poivre hors depot), gardees apres suppression du compte (duree : Q-ESSAI-10). 202 identique que le compte existe ou non ; l'existence n'est revelee qu'apres preuve des deux codes (`compte_existant`, `essai_deja_utilise`, 409 SIGNUP-EMAIL-TAKEN). |
| Consentements | case unique | Cases separees (E03, loi 2024/017) ; seules les CGU sont obligatoires ; enregistrees dans `consents` a la creation, `channel = web`. |
| Ou vit l'essai | colonnes sur `users` ; table d'essais a part | **Ligne `subscriptions` du compte** (`status = essai`, `plan` = formule de reference, `trial_code`, `expires_at` = fin, sans grace) : l'index unique (account_type, account_id) garde une ligne par compte, le paiement la fait passer `actif`. Historique anti-abus dans `trial_grants`. |
| Duree et contenu | constantes, variables d'environnement | **Objet de pack `kind: "trial"`** (global, surchargeable par le pays seulement) : `plan`, `duration_days` (1-30), `quotas` bornes (dont `sms_per_month`), `exclude_features`, `sync_drain_hours`, `notices_days_before_end`. Decouverte marquee `retired` (gardee pour l'immuabilite, ADR-007). Aucune duree en dur. |
| Fin de l'essai | `debut + 120 h` (fin au milieu d'une journee) | **Minuit local** qui suit le jour `date locale du debut + duration_days`, fuseau du pack pays ; `last_day` affiche (« jusqu'au … inclus »). Calcule par le serveur seulement (Dart n'a pas de base IANA, Q-PAR-SPEC-04). |
| Statut des droits | statut calcule par le serveur seul | **Regle de moteur partagee TS + Dart** (annexe A, vecteurs `state`) a partir des droits signes (`grants`) : `essai`, `actif`, `grace`, `lecture_seule` ; `gratuit` deprecie. Jeton de droits v2 (grants, read_only, trial, server_time), valable 30 j apres la fin pour afficher la lecture seule hors ligne. |
| Apres la grace d'un abonnement paye | retour a Decouverte (code actuel) | **Lecture seule** (RG-ABO-01 a la lettre, D-11) : Q-QA-03 close. |
| Erreur | 402 (non traite par les clients, « reserve » RFC 9110) ; nouveau code d'erreur (casse l'enumeration fermee des clients) | **403 `PLAN_REQUIRED`, `details.rule = SUB-READ-ONLY`** (reason, read_only_since, scope), comme PAY-* : les clients montrent deja un verrou de formule. |
| Quelles ecritures refusent | liste de routes interdites (toute nouvelle route oublierait la porte) | **Refus par defaut** de toute ecriture utilisateur, liste fermee d'exceptions `@AllowWhenReadOnly` (auth, profil, consentements, export, suppression, paiement, mesure d'usage), testee contre `openapi.json`. Droits evalues sur **la ferme visee** (proprietaire ou organisation), sinon l'organisation, sinon le compte, jamais sur l'acteur seul. Lectures toujours permises. |
| Synchro hors ligne | refuser tout le lot (bloque les autres fermes d'un veterinaire) ; rejeter (le mobile abandonne la saisie) | **`held[]`** dans la reponse de `/sync/push` : ni applique ni rejete ; le mobile garde la file, sans tentative comptee, et la renvoie apres paiement. Saisies hors ligne faites avant la fin : acceptees pendant `sync_drain_hours` (Q-ESSAI-04). Le mobile bloque lui-meme les saisies quand la regle dit `lecture_seule` (horloge bornee par `server_time`). |
| Comptes Decouverte existants | migration qui ecrit l'essai a l'heure ou elle tourne | Migration **de schema seulement** (reversible) ; essai accorde par une **commande idempotente** `trial:legacy-start --at=<mise en ligne>` (`--dry-run`, `--rollback` limite a `source = migration_decouverte` sans paiement), puis bascule `TRIAL_ENFORCEMENT=on`. Avant la bascule, comportement inchange. Message app + e-mail (SMS : Q-ESSAI-06). |
| E-mail | SMTP code en dur ; dependance nodemailer d'office | Interface `EmailSender` (to, subject, text, html, template_code, lang, message_id, sensitive) ; adaptateurs **`simulateur`** (dev/test, journal + echo hors production) et **`connector`** (canal `email` des connecteurs ADR-002, API HTTP, aucune dependance). SMTP seulement si le PO le choisit (Q-ESSAI-01) : ADR courte nodemailer a ce moment. Journal `outbound_emails` (serveur). Gabarits dans les packs. |
| Application eleveur web | tout le mobile porte, hors ligne | **Lot P1.5**, en ligne seulement au MVP web, meme compte et memes routes REST, perimetre reduit (voir `docs/plan/lots/P1.4.md` §P1.5). |

## Donnees (revue de migration de l'architecte)
`users` + `email_verified_at`, index unique `lower(email)` (hors supprimes ; arret si doublons) ; `subscriptions` + `trial_code`,
index partiel `(expires_at) WHERE status = 'essai'` ; nouvelles tables **serveur uniquement** (non synchronisees, comme
`outbound_messages`, dossier 03 §8 ; `created_at`/`updated_at`) : `trial_grants` (uniques sur les empreintes), `signup_requests`
(purge 24 h, index `(phone, created_at)`, `(email_norm, created_at)`, `(expires_at)`), `outbound_emails` (`(status, queued_at)`).
Chaque migration : up, down, up teste ; down sans perte de donnee anterieure au lot.

## Consequences
- Parite RG-PAR-02 : nouveau moteur TS + Dart, 36 vecteurs ; `trial_window` serveur seulement.
- Cout par ecriture : une lecture des droits par ferme distincte d'un lot, en cache (60 s, invalide au paiement et au debut
  d'essai) ; index existant `subscriptions_account_uq`.
- Anciennes versions du mobile : elles voient `expires_at` passe et retombent sur leurs fonctions gratuites codees ; le serveur
  refuse leurs ecritures (403, `held` ignore = changements gardes en file). Version minimale a imposer (MS-05).
- Le dossier v2.2 (01 EF-AUT-01, EF-ABO-01, RG-ABO-01 ; 02 E02, E50 ; 03 users, subscriptions ; 05 §1, §16, §20) est a mettre a jour.
- Risques : pompage de SMS (budget), delivrabilite e-mail (SPF/DKIM/DMARC), horloge du telephone reculee (bornee par
  `server_time`, pas supprimee).

## Annexe A — statut des droits (`entitlementState`, TS et Dart, vecteurs `state`)
Entree `{ now, grants[] }`, instants compares comme instants, intervalles semi-ouverts `[debut, fin)`.
A1 essai : vivant si `state = en_cours`, `expires_at` valide et `now < expires_at` (phase `essai`, fin `expires_at`) ; jamais de grace.
A2 paye : `state` ≠ `en_cours` → termine ; `expires_at` nul ou `now < expires_at` → `actif` ; sinon `grace_until` et `now < grace_until` → `grace` ; sinon termine. Fin des droits = `grace_until ?? expires_at`.
A3 parmi les vivants : rang le plus haut, puis paye avant essai, puis actif avant grace, puis fin la plus tardive (nulle = sans fin), puis premier indice.
A4 aucun vivant : `lecture_seule`, formule du droit dont la fin connue est la plus tardive (fin inconnue apres, puis rang, puis indice) ; `read_only_since` = cette fin si elle est passee, sinon nul.
A5 aucun droit : `lecture_seule`, formule et date nulles. Sortie `{status, plan, read_only, ends_at, read_only_since, grant}`, instants en UTC avec millisecondes.

## Annexe B — fenetre d'essai (`trialWindow`, serveur, vecteurs `trial_window`)
B1 `d0` = date locale de `started_at` dans le fuseau ; `last_day = d0 + duration_days` ; `expires_at` = 00:00 locale de `last_day + 1`.
B2 changement d'heure : decalage du jour vise. B3 minuit local inexistant : premier instant local suivant. B4 `duration_days`
hors 1-30 ou non entier → `invalid_duration` ; fuseau inconnu → `invalid_timezone`.
