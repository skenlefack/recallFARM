# ADR-018 — Inscription en libre service, essai porte par un pack et lecture seule

## Statut
PROPOSE — 2026-12-05 (architecte, lot P1.4). Revise le meme jour : complements PO de D-11 (points 6 a 9) et revue
independante (B-1, M-1 a M-6, m-1 a m-15), puis contre-revue (P-1 a P-4, n-1 a n-6), D-11 points 10 a 14 et SEC-01 (`docs/security/modele-menace-inscription-purge.md`,
branche feat/P1.4-securite). Contrat : `docs/contracts/inscription-essai.openapi.json` 0.3.0, specification de purge `docs/contracts/purge-decouverte.criteria.json`, schemas
`pack-objet-essai` et `pack-objet-politique-droits`, vecteurs `packages/params/vectors/entitlements.json` v2.

## Contexte
Le site ne cree aucun compte ; seul le mobile cree un compte par code SMS (EF-AUT-01). Decouverte est gratuite sans limite ;
apres la grace, le code rend Decouverte (Q-QA-03). D-11 : inscription sur le site (telephone ET e-mail, deux codes), essai Pro
tire d'un pack, puis lecture seule (sauf « rappel fait ») ; e-mails par Postmark ; comptes Decouverte existants supprimes.
Volumetrie (dossier 15, **estimation**, pas un decompte) : 35 700 a 50 000 comptes, ~150 inscriptions/jour ; ecritures dominees
par `/sync/push` (1 M de rappels/an) : la porte de lecture seule est sur le chemin chaud (p95 < 300 ms).

## Options et decisions
| Sujet | Options ecartees | Decision |
|---|---|---|
| Preuve a l'inscription | un code commun aux deux canaux (prouve un seul canal) ; SMS et e-mail envoyes ensemble (SMS payes avant toute preuve) | **Deux codes, e-mail d'abord** : `signup` envoie le code e-mail, `verify-email` le controle puis envoie le SMS, `verify` controle le SMS (M-5). Demande `signup_requests` a **UUID client** (idempotence, 409 SIGNUP-IDEMPOTENCY), codes haches, 10 min, 5 echecs par etape + verrous par numero et IP d'AuthService. Etapes numerotees 1 a 3 (n-3). Inscription assistee : tranchee par SEC-01, route authentifiee de l'agent en V1, rien au pilote (n-4). Pays et indicatif : `GET /v1/countries` ; textes et versions des consentements : `GET /v1/legal/texts`. |
| Anti-abus | captcha tiers (dependance, donnees hors du pays) | Limites chiffrees par SEC-01 (SIG-L01 a L31) : numero (cles propres a l'etape 1, C03), tranche de numeros, adresse, domaine, IP (IPv4 ou /64) et **prefixe /24 ou /48** (C05), budgets e-mail et SMS (horaire et journalier) ; `/auth/otp/request` recoit un budget pour les numeros sans compte (C01, BE-07). Pays a pack publie seulement. **Un essai par numero ET par e-mail** : `trial_grants` d'empreintes HMAC-SHA256 avec poivre hors depot et **`hash_key_id`** (rotation : verifier toutes les cles actives, ecrire avec la courante) ; empreinte e-mail par `trialEmailKey` (NFKC, minuscules, sous-adresse retiree, points Gmail et googlemail.com, domaine IDNA) (m-8, SEC-01 §6). Adresse non prouvee d'un autre compte : la preuve l'emporte (hypothese Q-ESSAI-23). Reponses identiques avant la derniere etape ; l'existence n'est revelee qu'apres les deux codes. |
| Consentements | case unique | Cases separees (E03, loi 2024/017), CGU seules obligatoires, `channel = web`. Compte existant : CGU et cases cochees enregistrees ; une case non cochee n'est jamais lue comme un retrait (m-9). |
| Ou vit l'essai | colonnes sur `users` ; table a part | **Ligne `subscriptions` du compte** (`status = essai`, `trial_code`, `expires_at` = fin, sans grace) ; le paiement la fait passer `actif` (la periode payee part de la fin d'essai : `activate()` le fait deja quand la formule est la meme). Historique anti-abus : `trial_grants`. |
| Duree et contenu | constantes, environnement | **Objet de pack `trial`** (global, surchargeable par le pays) : `plan`, `duration_days`, `quotas` (D-11 : 10 SMS, 1 ferme, 0 camera), **comptes sur toute la duree de l'essai** (`quota_period: essai`), pas par mois (m-12, n-2). Decouverte `retired` (gardee pour ADR-007) ; un droit sur une formule retiree n'est jamais emis et la facturation n'ecrit plus `decouverte` (m-4). |
| Fin de l'essai | `debut + 120 h` | Minuit (heure du pays) a la fin du jour « date d'inscription + 5 » : **l'essai dure entre 5 et 6 jours** selon l'heure d'inscription (m-11, Q-ESSAI-13). Calcul serveur seulement : **ecart assume a RG-PAR-02** (Dart n'a pas de base IANA, Q-PAR-SPEC-04) ; le jeton porte `expires_at` et `last_day` calcules (m-6). |
| Statut des droits | statut calcule par le serveur seul ; un seul statut par compte (faux pour un veterinaire ou une ferme d'organisation) | **Regle partagee TS + Dart** (annexes A et C) appliquee **par ferme** : le jeton v2 porte une reserve de droits (avec fonctions et quotas, m-1), les indices du compte et `farms[]` (B-1). Jeton a signature valide mais expire : droits lus, lecture seule ; jeton absent : lecture seule sans fonctions affichees (m-7). |
| Apres la grace d'un abonnement paye | retour a Decouverte | **Lecture seule** (RG-ABO-01, D-11) : Q-QA-03 close. |
| Erreur | 402 ; nouveau code d'erreur | **403 `PLAN_REQUIRED`, `details.rule = SUB-READ-ONLY`** (reason, read_only_since, scope). |
| Ecritures refusees | liste de routes interdites | **Refus par defaut**, exceptions fermees `@AllowWhenReadOnly` (auth, profil, consentements, export, suppression, paiement, mesure d'usage, **retrait de membre** M-4, **confirmation de rappel**), testees contre `openapi.json`. Droits de **la ferme visee**, sinon de l'organisation, sinon du compte. Prefixes hors politique ecrits (`/admin`, `/studio`, `/dev`, webhooks, `/ingest`) (m-14). |
| « Rappel fait » (D-11 point 6) | REST seulement | Permis **par tous les canaux** : REST, action en file, synchro (acte qui ferme un rappel ouvert : etape due calculee par le moteur de rappels pour ce sujet et cette maladie, n-1), USSD, reponse SMS. Liste des actions dans l'objet de pack **`entitlement_policy`** (`read_only_allowed_actions`). USSD et SMS n'ont pas d'utilisateur HTTP : regle appliquee dans les services metier (M-2). |
| Synchro et actions en file | refuser tout le lot ; rejeter | **`held[]`** dans `/sync/push` et **403 SUB-READ-ONLY = action retenue** pour la file REST (M-1) : ni rejet ni tentative comptee, renvoi apres paiement. **Fenetre de rejeu** `entitlement_policy.sync_drain_hours` : applique si **l'heure du serveur** a la reception < `read_only_since` + fenetre (en-tete `X-RF-Replay`), fenetre nulle si `read_only_since` est nul ; risque accepte : un client modifie peut glisser une saisie pendant la fenetre (M-6). Le web n'envoie jamais `X-RF-Replay` (n-6). |
| Comptes Decouverte existants (D-11 points 9 a 11) | essai pour eux (ancien point 5) ; suppression physique | **Suppression = effacement d'EF-CON-04** (fonction reutilisee, BE-06 ; 03 §0.1 interdit la suppression physique et le mobile a besoin des tombes). Criteres, preavis, verrous, sauvegarde et retour : **`docs/contracts/purge-decouverte.criteria.json`** (lisible par machine, test de contrat). Phases : dry-run par defaut (decompte par motif, comptes synchronises dans les 30 derniers jours) ; **preavis de 30 jours** par SMS et dans l'application avec lien d'export et proposition d'essai (D-11 point 10) ; execution avec `--execute`, accord ecrit du PO et sauvegarde pgBackRest de moins de 24 h (reprise au-dela : nouvelle sauvegarde). **Exclus** : tout compte avec une ligne `payments` a son nom (payeur ou numero) quel que soit le statut, sauf echec definitif sans debit (echoue depuis plus de 90 jours et absent des divergences de rapprochement, car `echoue` peut encore passer `confirme`) ; payeur pour une organisation ; `price_minor` non nul ; traces de facturation dans `audit_log` (couvre la ligne reecrite en `decouverte` par billing.service.ts:1079) ; essai ; toute adhesion meme `retire` ; ferme d'organisation ou partagee ; role de plateforme ; suppression demandee ; **actif pendant le preavis** (inscription, paiement, export : garde ses donnees, Q-ESSAI-21) (P-1, P-3, n-5). **Relecture de tous les criteres compte par compte** dans la transaction d'effacement, sous `users FOR UPDATE` et le verrou `checkout:<compte>` de la facturation ; hors perimetre : item `exclu` avec motif ; verrou occupe : `reporte` (P-2). **Plan de retour** : restauration sur une instance a part, reimport par compte (conflit de numero repris par une nouvelle inscription : rien d'ecrase, support ; nouvelles `sync_version` pour que les mobiles tirent les lignes ; fichiers d'export hors pgBackRest non restaurables), repete sur la pile de recette (QA-05-ROLLBACK) (P-4). **Jamais supprimes, en lecture seule** : anciens clients a abonnement fini, organisations sans abonnement (D-11 point 11). Preavis par vagues de 3 000 comptes/jour au plus, budget SMS propre, lien sans jeton (C08, C11) ; essai en un geste dans l'application pour un eleveur sans e-mail (hypothese Q-ESSAI-22, `POST /v1/me/trial`, C10) ; apres toute restauration de production, rejouer les effacements (C09) ; `operator_ref` dans l'audit (C17). Certificats QR emis : restent verifiables (signature seule). Agregats deja calcules : gardes. Sauvegarde gardee 35 jours puis detruite (Q-ESSAI-19). |
| E-mail | SMTP code en dur ; nodemailer | Interface `EmailSender` ; adaptateurs `simulateur` (dev, test) et **`connector` : Postmark par son API** (ADR-002, modele `infra/providers/modeles/postmark.json`, `POST /email`, en-tete `X-Postmark-Server-Token: ${env:POSTMARK_SERVER_TOKEN}`, flux `outbound`, notre `message_id` en `Metadata`). Postmark n'a pas de cle d'idempotence : jamais de renvoi aveugle apres un delai depasse. Jeton de test Postmark (`POSTMARK_API_TEST`) pour les essais sans envoi ; aucun e-mail reel sans accord du PO. Expediteur **no-reply@recallfarm.com** (D-11 point 12 ; SPF, DKIM, DMARC chez Postmark : OPS-01). Transfert hors du Cameroun : autorisation demandee par le PO ; **aucun e-mail reel avant son feu vert ecrit** (D-11 point 14, SEC-01 C02). |
| Application eleveur web | tout le mobile, hors ligne | **Lot P1.5**, en ligne seulement au MVP web, meme compte et memes routes REST ; jetons jamais dans `localStorage` (m-10, ADR-019 a venir). |

## Donnees (revue de migration de l'architecte)
`users` + `email_verified_at`, index unique `lower(email)` hors supprimes : un controle prealable liste les doublons
(identifiants seulement) et la migration s'arrete s'il y en a ; resolution par le support avec accord du PO (m-13).
`subscriptions` + `trial_code`, index partiel `(expires_at) WHERE status = 'essai'`. Tables **serveur uniquement**
(non synchronisees, comme `outbound_messages`, 03 §8 ; `created_at`/`updated_at`) : `trial_grants` (+ `hash_key_id`, uniques sur
les empreintes), `signup_requests` (purge 24 h ; index `(phone, created_at)`, `(email_norm, created_at)`, `(expires_at)`),
`outbound_emails` (`(status, queued_at)`), `account_purge_runs` et `account_purge_items` (`(run_id, status)`, `notice_sent_at`, motif ; identifiants seulement). Chaque migration :
up, down, up teste ; down sans perte de donnee anterieure au lot.

Regles de donnees ajoutees a la revue DI-01 :
- **Preuve d'adresse** : `email_verified_at` appartient a l'ADRESSE. Un declencheur `users_email_proof_reset` (BEFORE UPDATE OF email) la
  remet a NULL quand `lower(email)` change, quel que soit le code qui ecrit (profil, `accounts:set-email`), SAUF si la meme instruction pose
  elle-meme une nouvelle valeur de `email_verified_at` (un chemin qui change l'adresse ET la prouve le fait en une instruction ; un chemin qui oublie la
  preuve reste protege). CHECK `users_email_proof_chk` : pas de preuve sans adresse. Le retour (down) sauve l'adresse avec la preuve ; le up ne rend la preuve que si l'adresse est inchangee.
- **`outbound_emails.body` ne contient jamais de secret** (code d'inscription, lien de connexion ou de reinitialisation, meme hache) : la
  colonne est NULLABLE et les modeles porteurs de secret ne stockent pas leur corps (journal : modele, destinataire, statut, fournisseur).
  Seuls les modeles sans secret (avis, recus) peuvent garder leur corps. Conservation et purge : `queued_at` est indexe pour la purge ;
  lignes gardees 90 jours, avis de preavis de purge 12 mois (PO, 2026-12-08, questions.md Q-ESSAI-22 ; mise en oeuvre : docs/plan/requests.md, IN-01).
- Listes fermees en base : `outbound_emails.status` (`en_file`, `envoye`, `delivre`, `echoue`, `rebondi`, `reporte`, `inconnu`) et `lang` (`fr`, `en`) ;
  `account_purge_items.reason` = motifs de `docs/contracts/purge-decouverte.criteria.json` (`exclusions[].reason`, `restaure` compris), present si et seulement si `status = 'exclu'` (CHECK `account_purge_items_exclu_reason_chk` ; `a_traiter`, `reporte`, `efface` : NULL). Un compte restaure par le plan de retour passe `exclu` / `restaure`, jamais `a_traiter` (une passe reprise le retraiterait), et X-RESTORED l'exclut des passes suivantes (Q-ESSAI-23) ; empreintes `trial_grants` = 64 caracteres hexadecimaux minuscules.
- Ordre de livraison : 026 (`TrialAccountColumns`, ex-023) et 027 (`SignupTrialTables`, ex-024) s'executent apres 025 (`PasswordAuth`, deja en production), dans l'ordre de leurs numeros, en production comme sur une base neuve (Q-MDP-08, ADR-017 point 10 : renumerotees avant fusion, jamais d'inversion).

## Consequences
- Parite : moteur TS + Dart (groupes `state` et `per_farm`) ; `trial_window` serveur seulement (ecart ecrit ci-dessus).
- Cout : une lecture des droits par ferme distincte d'un lot, en cache 60 s invalide au paiement et au debut d'essai.
- Clients anterieurs : ils ignorent `held` (tentative comptee, `handled.isEmpty` arrete le cycle, sync_engine.dart:406),
  marquent rejetees les actions refusees et appliquent les droits du compte aux fermes d'autrui : **version minimale (MS-05)
  avant `TRIAL_ENFORCEMENT=on`**.
- Compte provisoire jamais synchronise (EF-AUT-02, MS-04) : le mobile autorise la saisie jusqu'a minuit (fuseau de l'appareil)
  a la fin du jour « date de creation locale + duration_days » du pack embarque ; le serveur decide a la premiere synchro.
- Dossier v2.2 a mettre a jour (01 EF-AUT-01, EF-ABO-01, RG-ABO-01 ; 02 E02, E50 ; 03 ; 05 §1, §16, §20).
- Risques : pompage de SMS, delivrabilite des e-mails, horloge reculee (bornee par `server_time`), purge irreversible hors
  sauvegarde.

## Annexe A — statut des droits (`entitlementState`, TS et Dart, vecteurs `state`)
Entree `{ now, grants[] }`, intervalles semi-ouverts `[debut, fin)`, instant illisible = invalide.
A1 essai : vivant si `en_cours`, fin valide et `now < expires_at` ; jamais de grace ; fin illisible ou nulle : termine, fin inconnue.
A2 paye : un instant illisible : termine, fin inconnue ; `state` ≠ `en_cours` : termine ; `expires_at` nul ou `now < expires_at` : `actif` ; sinon `now < grace_until` : `grace` ; sinon termine. Fin = `grace_until ?? expires_at`.
A3 vivants : rang le plus haut, puis paye avant essai, puis actif avant grace, puis fin la plus tardive (nulle = sans fin), puis premier indice.
A4 aucun vivant : `lecture_seule`, formule du droit a la fin connue la plus tardive (inconnue apres, puis rang, puis indice) ; `read_only_since` = cette fin si passee ; motif `essai_termine` ou `abonnement_termine` selon ce droit.
A5 aucun droit : `lecture_seule`, motif `aucun_droit`. Sortie `{status, plan, read_only, read_only_reason, ends_at, read_only_since, grant}`.

## Annexe B — fenetre d'essai (`trialWindow`, serveur, vecteurs `trial_window`)
B1 `last_day` = date locale du debut + `duration_days` ; `expires_at` = 00:00 locale du lendemain. B2 changement d'heure : decalage
du jour vise. B3 minuit inexistant : premier instant local suivant. B4 duree hors 1-30 ou non entiere : `invalid_duration` ;
fuseau inconnu : `invalid_timezone`.

## Annexe C — decision d'ecriture par cible (`writeDecisions`, TS et Dart, vecteurs `per_farm`)
C1 ferme presente dans le jeton : regle A sur ses droits. C2 ferme absente : possedee par le compte (creee hors ligne) -> droits du
compte ; sinon -> le serveur decide (permis localement, `held` ou 403 possible). C3 sans ferme : droits du compte. C4 permis si pas
en lecture seule, ou si l'action est dans `allowed_actions` (`entitlement_policy`).
