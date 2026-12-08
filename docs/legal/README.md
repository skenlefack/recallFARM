# Textes légaux de RecallFarm (SEC-02) — PROJET

Auteur : securite-conformite. Date : 2026-12-08. Demande du PO du 2026-12-08 (tâche SEC-02), branche `feat/P1.4-textes-legaux`
(partie de `int/P1.4-email` cce7fe6), révisée le 2026-12-08 après la revue de l'orchestrateur sur cbc1706 (M1 à M10, m1 à m12)
et la fusion de `int/P1.4-email`. **Premier projet complet, à faire relire par un juriste (et le DPO) avant toute
publication.** Aucun de ces textes n'est en ligne ; aucun code applicatif n'est modifié.

## 1. Fichiers et découpage

| Fichier | Contenu | Servi par |
|---|---|---|
| `cgu.fr.md`, `cgu.en.md` | Conditions générales d'utilisation | `GET /v1/legal/texts?type=cgu&lang=fr|en` |
| `confidentialite.fr.md`, `confidentialite.en.md` | Politique de confidentialité | `GET /v1/legal/texts?type=confidentialite&lang=fr|en` |
| `resume.fr.md`, `resume.en.md` | « Ce qui change pour vous », à afficher à l'inscription au-dessus des cases | clés i18n web et mobile (§6.3) |

Choix de découpage : un fichier par type et par langue, comme l'API (`type` x `lang`) ; le résumé est séparé parce que le
contrat `LegalTextView` n'a pas de champ pour lui (`summary` est le libellé de la case, pas une page). Dans les fichiers
anglais, seul le repère `[A VALIDER` reste en français (le test de publication le cherche) ; la note qu'il contient est en
anglais.

Les sections ne citent **aucun numéro d'article de loi**. La loi camerounaise n° 2024/017 est citée par son nom, avec
« intitulé exact à confirmer ». Les mots « article 1 », « article 2 » des textes renvoient aux sections des textes eux-mêmes.

## 2. Versions proposées (`text_version`)

| Type | Version proposée | Remplace | Libellé de la case (`summary`) proposé |
|---|---|---|---|
| `cgu` | `cgu-2026-12` | `cgu-2026-10` (texte de travail, `brouillon`) | fr « J'accepte les conditions d'utilisation et la politique de confidentialité. Je suis majeur(e), ou j'agis avec l'accord de mon représentant légal. » ; en « I accept the terms of use and the privacy policy. I am of legal age, or I act with the agreement of my legal representative. » (Q-SEC01-04, V-04) |
| `confidentialite` | `confidentialite-2026-12` | `confidentialite-2026-10` | fr « J'ai lu la politique de confidentialité. » ; en « I have read the privacy policy. » (inchangés) |

Le suffixe `2026-12` est celui du projet ; au moment de la publication, prendre le mois de publication réel, **le même pour
les deux types** (écart E-06). La nouvelle version de `confidentialite` est celle qu'exige SEC-EM-01 §2 et §3 (rappels par
e-mail, Postmark). Les consentements recueillis **sur le site** la référencent (le web lit les versions servies par l'API).
**Pas ceux du mobile** : `apps/mobile/lib/features/onboarding/consents_screen.dart` écrit en dur `kConsentTextVersion =
'cgu-2026-10'` pour toutes les portées, et `POST /v1/me/consents` ne vérifie pas la version (écart E-13, condition §6.1).

## 3. Points à valider

Chaque point porte une balise visible `[A VALIDER : ...]` dans les textes (19 par fichier de CGU, 42 par fichier de
politique, 2 par résumé, mêmes points en fr et en ; plusieurs balises peuvent porter sur un même point). Qui tranche : J = juriste, P = PO, D = DPO, T = équipe technique (le texte ne se
publie qu'une fois la fonction livrée), E = exploitation.

| ID | Point | Où | Qui | Source |
|---|---|---|---|---|
| V-01 | Identité de l'éditeur et responsable du traitement (raison sociale, forme, siège, immatriculation, représentant) | CGU 1 ; Conf. 2 | P, J | Q-SEC02-01 |
| V-02 | Adresse de contact (e-mail, postale) | CGU 1 ; Conf. 11 | P | Q-SEC02-01 |
| V-03 | Citer les sources des calendriers de rappels | CGU 2 | J | — |
| V-04 | Âge de la majorité (21 ans selon une première lecture du droit civil camerounais) et libellé de la case | CGU 3 ; Conf. 8 | J, P | Q-ESSAI-12, Q-SEC01-04 |
| V-05 | Chiffre « 5 jours » dans le texte ou renvoi à « la durée affichée » (paramètre du pack) | CGU 4 | J | D-11 point 3 |
| V-06 | Taxes, mentions de facturation | CGU 6 | J, P | Q-SEC02-05 |
| V-07 | Durée des périodes payées, renouvellement, rétractation, remboursements (aujourd'hui manuels) | CGU 6 | P, J | Q-SEC02-05 |
| V-08 | Comptes Découverte : date du préavis ; la suppression est-elle opposable à des comptes ouverts sous d'autres conditions ? | CGU 7 | J, P | D-11 points 9 à 11 |
| V-09 | Limites de responsabilité, plafond, exclusions | CGU 10 | J | — |
| V-10 | Suspension : prévenance, contestation, durée | CGU 11 | J, P | — |
| V-11 | Supprimer son compte depuis le site (espace éleveur web à venir) | CGU 12 | P | ADR-019 |
| V-12 | Pas de remboursement du fait d'une suppression | CGU 12 | J, P | — |
| V-13 | Délai de prévenance d'un changement des CGU, effet d'un refus | CGU 13 | J | — |
| V-14 | Droit applicable, tribunal, règlement amiable, règles de consommation | CGU 14 | J | — |
| V-15 | Version linguistique qui fait foi | CGU 14 | J | — |
| V-16 | DPO désigné, coordonnées, écran de l'application qui les montre | Conf. 2, 11 | P, D | EF-CMP-04, E-05 |
| V-17 | Intitulé exact de la loi 2024/017 ; l'intérêt légitime y est-il une base autonome ? | Conf. 3 | J | SEC-EM-01 §5.1 |
| V-18 | Base de l'inscription et des empreintes d'essai | Conf. 3.2 | D | SEC-01 §12.3 |
| V-19 | Base du suivi d'élevage : contrat (proposé) au lieu d'« intérêt légitime (surveillance sanitaire) » | Conf. 3.3 | D | E-03 |
| V-20 | Durée des fiches d'élevage restantes après suppression (registre : « 5 ans » sans point de départ) | Conf. 3.3 | P | Q-RET-01 (suite), E-03 |
| V-21 | Réglage d'opposition aux e-mails et SMS d'alerte (à livrer) | Conf. 3.5, 7 | T | EM-05 |
| V-22 | Durée de conservation réglée dans le compte Postmark | Conf. 3.6 | E | OPS-EM-01 |
| V-23 | Durée légale de conservation des pièces comptables (10 ans au registre T-04) | Conf. 3.7 | J | T-04 |
| V-24 | Réponse brute du prestataire de paiement (`payments.raw`) qui peut garder le numéro | Conf. 3.7 | P | Q-RET-01 (suite) |
| V-25 | « Aucune statistique envoyée aux services vétérinaires aujourd'hui » à revérifier à la publication | Conf. 3.9 | T | E-04, EF-CMP-08 |
| V-26 | Mesure d'usage : liée au compte, aucune opposition | Conf. 3.12 | T, D | E-01 |
| V-27 | Demandes de contact : 13 mois provisoires | Conf. 3.13 | P | Q-RET-01 |
| V-28 | Durée des preuves de consentement après la fin du compte (proposition 5 ans) | Conf. 3.14 | P | Q-RET-01 (suite) |
| V-29 | Hébergeur et pays de la production réelle | Conf. 4 | P | D-01, Q-SEC02-02 |
| V-30 | Opérateur SMS : nommer ou non, pays de traitement | Conf. 4 | P | Q-SEC01-03, Q-SEC02-03 |
| V-31 | Agrégateur de paiement : nommer ou non, pays de traitement | Conf. 4 | P | Q-SEC02-03 |
| V-32 | Transferts : référence de la démarche auprès de l'autorité, accord de traitement Postmark archivé, autres transferts | Conf. 5 | P, D | EM-01, D-11 point 14, D-14 point 5 |
| V-33 | Violation de données : délais légaux, autorité | Conf. 6 | J | EF-CMP-05 |
| V-34 | Délai légal de réponse à une demande de droits | Conf. 7 | J | — |
| V-35 | Nom et coordonnées de l'autorité de protection des données | Conf. 7 | J | — |
| V-36 | Suppression confirmée par mot de passe (aujourd'hui code SMS seulement) | Conf. 7 | T | E-11, BE-MDP-08 |
| V-37 | Stockage du site à revérifier (une seule valeur « site » en localStorage) | Conf. 9 | T | Q-WEB-MDP-10 |
| V-38 | WhatsApp : garder ou retirer la case ; entité Meta, pays, garanties | Conf. 3.4 bis ; CGU 2 | P, D | Q-SEC02-06, E-12 |
| V-39 | Promesses à livrer avant publication, une balise par promesse : NT-01 (aucun SMS vers un numéro non prouvé), EM-09 (purge d'`outbound_emails`), SEC-01-R7 (purge des empreintes à 24 mois), D-14 (rappels et alertes par e-mail), E-04 (retrait = sortie des statistiques) | Conf. 3.2, 3.4, 3.5, 3.6, 3.9, 5 ; CGU 2 ; résumés | T | E-08 |
| V-40 | Libellé « Recevoir mes rappels par SMS et e-mail » à livrer (aujourd'hui web « J'accepte de recevoir des rappels par SMS. », mobile « Recevoir des SMS ») | Conf. 3.4 ; résumés | T | SEC-EM-01 §2, E-08 |
| V-41 | Rectification d'une fiche de ferme en lecture seule : peut-elle dépendre du paiement ? | Conf. 7 | J | Q-SEC02-07, E-17 |
| V-42 | Puce, photo des chiens et mesures des capteurs non effacées à la suppression ; capteurs sans durée ; SMS et USSD entrants | Conf. 3.3 ; CGU 12 | T, P | E-15, E-19 |
| V-43 | Journaux bruts des conteneurs et de nginx : masquage et durée | Conf. 3.11 | E | E-16 |
| V-44 | Console d'administration : session en localStorage | Conf. 9 | T | E-20 |
| V-45 | Sauvegarde Android non désactivée | Conf. 9 | T | E-18 |
| V-46 | Entité contractante de Postmark (ActiveCampaign LLC) à lire dans l'accord de traitement | Conf. 4 | P | EM-01 |
| V-47 | Durée provisoire de l'historique de portée (T-12) | Conf. 3.8 | P | Q-RET-02 |

## 4. D'où viennent les faits (traçabilité)

| Fait affirmé dans les textes | Source dans le dépôt |
|---|---|
| Connexion par numéro ou e-mail + mot de passe ; lien de confirmation 24 h ; lien de mot de passe 1 h | D-13 points 1 à 3 ; `apps/api/src/users/link-tokens.ts` `LINK_TTL_S` |
| Essai 5 jours, fonctions Pro, quotas, fin à minuit du 5e jour, départ à la confirmation | D-11 points 3, 7, 13 (Q-ESSAI-13) ; D-13 point 2 |
| Lecture seule : ce qui reste permis (export, suppression, consentements, « fait », alertes, profil, paiement, essai, départ d'une organisation) | `docs/contracts/inscription-essai.openapi.json` `x-read-only-policy` (`allowed_writes`, `allowed_actions`) ; D-11 points 4 et 6 |
| Saisies hors ligne gardées puis renvoyées après paiement | même contrat, `held[]` |
| Comptes Découverte : préavis 30 jours par SMS, e-mail, application ; essai en un geste ; exclusions ; réinscription avec essai | D-11 points 9 à 11 ; Q-D14-02 ; Q-SEC01-01 ; Q-ESSAI-18, Q-ESSAI-20 ; `docs/contracts/purge-decouverte.criteria.json` 1.3.0 `notice`, `exclusions` |
| Un essai par personne, empreintes 24 mois, clé hors base, empreinte du numéro seulement s'il est prouvé | Q-ESSAI-10 ; `docs/security/modele-menace-inscription-purge.md` §6, §13 ; Q-MDP-01 |
| Demande d'inscription 24 h, compteurs ≤ 24 h | même modèle §13 |
| Rappels SMS et e-mail, consentement, arrêt dans Mes données, Postmark aux États-Unis, durées 24 mois / 90 jours / 12 mois | D-14 points 1 à 5 et compléments ; `docs/security/rappels-email-conformite.md` §1 et §3 (texte repris) ; Q-ESSAI-22 |
| Alertes graves : contrat, opposition dans Réglages | `rappels-email-conformite.md` §1.3, §5 (T-13) ; Q-SEC-EM-01 |
| Aucun SMS vers un numéro non prouvé | Q-MDP-01 point 3 (tâche NT-01) |
| Suppression : 30 jours annulables ; ce qui est effacé ou remplacé ; paiements gardés sans numéro ; consentements gardés | EF-CON-04 ; `apps/api/src/users/retention.service.ts` `executeDeletion` |
| Paiement mobile money et carte ; données de carte jamais gardées | ADR-017 D8 ; `apps/api/src/billing/billing.service.ts` (`payer_fields` « never stored ») |
| Durées : compte, paiements 10 ans, audit 5 ans, exports 7 jours, prospects 13 mois, mesure d'usage 24 mois, sauvegardes 35 jours, historique de portée | `apps/api/src/users/data-registry.ts` T-01 à T-12 ; Q-RET-01, Q-RET-02, Q-ESSAI-19 |
| Journaux techniques 14 jours | `infra/observability/loki/loki.yml` `retention_period: 336h` |
| Seuil de 5 fermes | RG-SUR-01, RG-SUR-02 ; `apps/api/src/organisations/organisations.service.ts` `K_ANONYMITY_MIN = 5` |
| Export sous 72 h | EF-CON-03 ; mobile `export_desc` (lien 7 jours) |
| Base chiffrée sur le téléphone | `apps/mobile/lib/core/db/local_db.dart` (sqflite_sqlcipher) |
| Site : jetons en mémoire, une valeur « site » en localStorage | SEC-01 §8 ; Q-WEB-MDP-10 |
| Libellés des écrans (Mes données, Exporter mes données, Supprimer mon compte, case surveillance) | `apps/mobile/lib/core/i18n/strings_fr.dart`, `strings_en.dart` ; le libellé de la case des rappels est celui **proposé** par SEC-EM-01 §2, pas encore livré (V-40) |
| Case WhatsApp recueillie | web `apps/web/src/lib/i18n-signup.ts` (`signup.consent.whatsapp`), mobile `consents_screen.dart` (`messages_whatsapp`) |
| Puce et photo du chien, mesures de capteurs | `apps/api/src/database/entities/farming.ts` (`chip_number`, `photo_uri`), `economy.ts` (`telemetry`) ; absents d'`executeDeletion` |
| Certificat vérifié par QR : nom de l'animal, espèce, maladie, date, validité | `apps/api/src/health/dto.ts` `CertificateVerifyView` |
| SMS et USSD entrants : confirmation de rappel, mortalité | `apps/api/src/notifications/inbound.service.ts` |
| Console : session en localStorage ; paiement suivi (numéro masqué, complet en sessionStorage) | `apps/web/src/api/session.ts` (`rf.session.v1`), `apps/web/src/admin/paymentTracker.tsx` |
| Journaux Docker bruts, rotation par taille | `docs/DEPLOIEMENT.md` §7 (« Rotation `json-file` … `max-size: 50m` ») |
| Sauvegarde Android | `apps/mobile/android/app/src/main/AndroidManifest.xml` (`allowBackup` absent, donc actif par défaut) |
| Essai à la création d'un compte par code | `apps/api/src/users/auth.service.ts` (`startTrial(..., 'otp_verify')`) ; contrat `x-trial-start` |
| Recette chez Infomaniak (Suisse), production prévue au Cameroun | `docs/plan/questions.md` D-01 ; `docs/DEPLOIEMENT.md` |

## 5. Écarts entre le registre, le code et ce que les textes doivent promettre

Classement securite-conformite. Aucun critique ni élevé : rien ne bloque l'intégration de cette branche (documents seuls).
Plusieurs écarts sont des **conditions de publication** (§6.1). Chaque écart a une demande dans `docs/plan/requests.md`.

| ID | Gravité | Écart | Demande |
|---|---|---|---|
| E-01 | Moyen | T-07 dit « événements anonymisés » ; `analytics_events` garde `user_id` et `device_id_hash` (données pseudonymisées, donc personnelles). Aucun moyen de s'opposer n'existe, alors que le contrat (`allowed_writes`, `/v1/analytics/events`) dit « opt-out respecté ». Aucun client n'envoie d'événement aujourd'hui. | SEC-02-R1 (registre), SEC-02-R2 (opposition) |
| E-02 | Moyen | Le registre n'a aucune ligne pour l'inscription et l'essai unique (`signup_requests` 24 h, `trial_grants` 24 mois, compteurs) ; T-08 ne cite pas les journaux techniques (14 jours). T-01 sans `outbound_emails` et T-13 absent : déjà demandés (BE-EM-03, ligne SEC-EM-01). | SEC-02-R1 (texte T-14 prêt à coller) |
| E-03 | Moyen | T-02 : base « intérêt légitime (surveillance sanitaire) », inadaptée au suivi de son propre élevage (le contrat convient) ; durée « 5 ans » sans point de départ et sans purge qui l'applique ; à la suppression, les fiches sont pseudonymisées, pas effacées (Q-RET-01 suite, ouverte). | SEC-02-R1 ; décision PO via Q-RET-01 |
| E-04 | Faible | T-05 : la case `surveillance_agregats` est recueillie, mais aucun envoi d'agrégats aux services vétérinaires n'existe, et aucun calcul ne filtre sur ce consentement (la couverture des coopératives repose sur `partage_organisation`). Les textes promettent RG-CON-01 et la convention EF-CMP-08 pour l'avenir. | SEC-02-R3 (porte avant tout export) |
| E-05 | Moyen | Aucune coordonnée de DPO ni d'éditeur nulle part (EF-CMP-04, écran E65) ; les textes ne peuvent pas être publiés sans. | Q-SEC02-01 ; SEC-02-R5 |
| E-06 | Faible | Le consentement obligatoire `cgu_confidentialite` ne porte qu'**une** `text_version` (le web envoie celle des CGU) : la version de la politique acceptée à l'inscription ne se lit que par la date. | SEC-02-R3 (règle « publiés ensemble, même suffixe » + test) |
| E-07 | Faible | `legal-texts.ts` (branche `feat/P1.4-v2-elevage`) annonce des textes « sans pays ni espèce », or la politique doit nommer le Cameroun, sa loi et le transfert hors du pays. Acceptable pour le pilote (un seul pays) ; à revoir avant un deuxième pays. | Q-SEC02-04 |
| E-08 | Moyen | Promesses des textes qui ne sont pas encore tenues par le code, chacune balisée dans les textes : purge d'`outbound_emails` à 90 jours et effacement à la suppression (EM-09, SEC-01-R4) ; purge des empreintes `trial_grants` à 24 mois (SEC-01-R7 : aucune purge) ; opposition aux alertes (EM-05) ; aucun SMS vers un numéro non prouvé (NT-01) ; rappels et alertes par e-mail (D-14, pas livré) ; libellé de case « Recevoir mes rappels par SMS et e-mail » (web et mobile) ; retrait de `surveillance_agregats` = sortie des statistiques (E-04) ; registre T-01, T-03, T-13 (BE-EM-03). | demandes existantes ; portes §6.1 |
| E-09 | Faible | Durée de conservation des preuves de consentement et de `payments.raw` après suppression non fixée. | Q-RET-01 (suite), existante |
| E-10 | Moyen | Lieu d'hébergement de la production réelle non fixé (D-01 provisoire : Suisse pour la recette). Si de vraies données restent hors du Cameroun, c'est un transfert à autoriser et à écrire dans la politique. | Q-SEC02-02 |
| E-11 | Moyen | Suppression du compte : `DELETE /v1/me` n'accepte qu'un code SMS (`confirmOtp`) ; un compte créé sur le site (numéro non prouvé, SMS bloqués) ne peut pas supprimer son compte lui-même. Il ne peut pas non plus se connecter à l'application actuelle (code SMS seulement). Le texte mobile dit « Confirmation par code SMS ». | SEC-02-R4 (BE-MDP-08, MOB-MDP-01) |
| E-12 | Moyen | La case `messages_whatsapp` est recueillie (web `i18n-signup.ts`, `Signup.tsx` ; mobile `consents_screen.dart`) alors qu'aucun envoi WhatsApp n'existe et que le registre ne décrit ni le destinataire (Meta) ni le transfert (EM-07). Section 3.4 bis ajoutée, balisée. | Q-SEC02-06 |
| E-13 | Moyen | Le mobile envoie `text_version = 'cgu-2026-10'` en dur pour toutes les portées (`consents_screen.dart` l. 26 et 201) ; `POST /v1/me/consents` accepte toute version. Après publication, les consentements mobiles ne prouveraient pas le texte vu. | SEC-02-R7 |
| E-14 | Moyen | `assertSignupOpen` (refus en production tant que les textes sont `brouillon`) n'est appelé que par `SignupService.register` (`signup.service.ts` l. 103, branche `feat/P1.4-v2-elevage`). `POST /v1/auth/otp/verify` crée encore un compte et démarre l'essai (`auth.service.ts`, `startTrial(..., 'otp_verify')`) sans ce contrôle : en production, des comptes naissent sous des textes non validés. | SEC-02-R8 |
| E-15 | Moyen | `executeDeletion` n'efface ni `dogs.chip_number` ni `dogs.photo_uri` (ni le fichier de la photo) : « les fiches ne contiennent plus votre nom ni votre numéro » est vrai, « plus liées à vous » ne l'est pas (une puce identifie le chien et, par le fichier national, son détenteur). | SEC-02-R8 |
| E-16 | Moyen | Journaux : Loki garde 14 jours, masqués ; mais les journaux bruts des conteneurs (`docker compose logs`, pilote `json-file`, rotation par taille seulement, `DEPLOIEMENT.md` §7) et ceux de nginx sur l'hôte gardent IP et parfois numéro en clair, sans durée. | SEC-02-R11 |
| E-17 | Faible | En lecture seule, `PATCH /v1/me` ne laisse passer que `name` et `language` ; les champs personnels d'une ferme (nom, localité, GPS, gérant) ne se corrigent plus sans payer. Le droit de rectification ne devrait pas dépendre du paiement. | Q-SEC02-07 ; SEC-02-R9 |
| E-18 | Faible | `AndroidManifest.xml` ne fixe pas `android:allowBackup` (actif par défaut) : la base locale (chiffrée) et les préférences peuvent partir dans la sauvegarde Google du téléphone. | SEC-02-R7 |
| E-19 | Faible | Données absentes du registre : mesures des capteurs (`telemetry`, aucune purge, absentes d'`executeDeletion`), SMS et USSD entrants (journaux de l'opérateur et des connecteurs), vérification publique des certificats (nom de l'animal, maladie, date). | SEC-02-R1, SEC-02-R8 |
| E-20 | Faible | Console d'administration : jetons dans `localStorage` (`rf.session.v1`, accès 15 min, rafraîchissement 30 jours) ; contraire à la règle « jetons en mémoire » des pages éleveurs (SEC-01 §8). | SEC-02-R10 |

## 6. Publication

### 6.1 Conditions avant de passer un texte en `valide`

1. Relecture par un juriste ; points V-01 à V-47 tranchés ; **toutes** les balises `[A VALIDER` et le bandeau « PROJET »
   retirés ; accord écrit du PO.
2. Code et exploitation qui tiennent les promesses : E-08 en entier (EM-09, SEC-01-R7, EM-05, NT-01, D-14 livré, libellé de la
   case des rappels livré sur le web ET le mobile, BE-EM-03 ; sinon retirer la phrase concernée du texte), E-11 (suppression par
   mot de passe, ou texte limité à la demande écrite), E-01 (opposition à la mesure d'usage, ou aucune mesure), E-05 (contact DPO
   affiché), E-12 (case WhatsApp retirée ou section validée), E-13 (le mobile envoie la version servie par l'API), E-14 (aucune
   création de compte sans textes valides), E-15 et E-16 (ou textes corrigés), OPS-EM-01 (durée Postmark).
3. Pièces du transfert archivées (EM-01) avant tout pilote avec de vrais éleveurs.
4. Les deux types publiés **ensemble**, même suffixe de version, fr et en ensemble.

### 6.2 Comment BE-EM-03 / BE-08 publient (`apps/api/src/users/legal-texts.ts`)

- **Règle retenue (option a)** : les nouveaux textes n'entrent dans `LEGAL_TEXTS` **qu'au commit qui les rend `valide`**.
  Raison : `currentLegalText` rend le premier enregistrement d'un type et d'une langue **sans regarder le statut**, et
  `GET /v1/legal/texts` est public : un brouillon placé en tête serait servi à tout le monde, balises comprises (ce qui
  contredirait aussi §6.1). D'ici là, les projets vivent ici, dans `docs/legal/`, et la relecture se fait sur ces fichiers.
  (Option b écartée pour ce lot : faire servir par `GET` le dernier `valide` hors recette ; plus de code, même effet.)
- Ce commit ajoute **en tête** quatre enregistrements (`cgu` fr et en, `confidentialite` fr et en), `version` du §2, `title` =
  titre du fichier, `summary` = libellé du §2, `body` = le Markdown du fichier sans bandeau ni balises, `published_at` =
  instant de publication (UTC), `status: 'valide'`. Il cite l'accord écrit du PO et la relecture du juriste (date, référence)
  et est relu par securite-conformite. Ne jamais retirer les versions anciennes : elles restent la référence des consentements
  déjà donnés (preuve).
- Tant qu'un texte en vigueur est `brouillon` (aujourd'hui les textes de travail `-2026-10`), `assertSignupOpen` refuse
  l'inscription du site en production (`SIGNUP-LEGAL-DRAFT`) : voulu. Il ne couvre pas la création de compte par code (E-14).
- Tests attendus dans la spec de `legal-texts.ts` (SEC-02-R6) : seuls les enregistrements `-2026-10` existants peuvent être
  `brouillon` (tout nouvel enregistrement est `valide`) ; aucun `body` ne contient `[A VALIDER` ni `PROJET` ; fr et en d'un même
  type ont la même `version` ; `cgu` et `confidentialite` en vigueur ont le même suffixe ; `version` ≤ 40 caractères (contrat
  `LegalTextView`).
- Le corps est servi en « Markdown simple » : les textes n'utilisent que titres, paragraphes, listes et gras, sans
  tableau (les droits sont une liste, lisible sur un petit écran). Vérifier le rendu web et mobile.

### 6.2 bis Décision du PO (2026-12-08) : publication du projet sur le site public avant la relecture du juriste

Le PO a décidé de **publier le projet tel quel** sur le site public, avant la relecture du juriste : pages `/conditions` et
`/confidentialite` (tâche web), avec un bandeau « Version provisoire, en cours de relecture juridique » (en : « Provisional
version, under legal review »), et les balises `[A VALIDER : ...]` remplacées à l'affichage par « (à préciser) » (en : « (to be
specified) »). Les fichiers de `docs/legal/` restent la source ; les balises n'y sont pas retirées.

Ce que cette décision **ne change pas** : la règle de `legal-texts.ts`. Ces pages ne passent pas par `LEGAL_TEXTS` ;
aucun enregistrement nouveau n'y entre avant le commit `valide` (option a, §6.2) ; l'inscription en production reste refusée
tant que les textes en vigueur ne sont pas `valide` (`assertSignupOpen`) ; aucun consentement ne référence une version
provisoire.

Risques acceptés par le PO (avis securite-conformite : moyen, non bloquant pour l'intégration) :
- un texte non relu par un juriste est rendu public et peut être opposé à RecallFarm tel qu'il est écrit ;
- plusieurs promesses balisées ne sont pas encore tenues par le code (E-08 : NT-01, EM-09, SEC-01-R7, D-14, EM-05, E-04 ;
  E-11, E-15, E-16) : un lecteur peut s'en prévaloir ; « (à préciser) » masque à l'affichage qu'il s'agit de fonctions à livrer ;
- éditeur et contact du DPO absents (E-05) : la page publique n'indique à qui écrire qu'une fois Q-SEC02-01 tranchée.
Mesures demandées à la tâche web : bandeau visible en haut de chaque page, date de mise en ligne affichée, aucune case à cocher
sur ces pages, lien depuis le pied de page seulement ; retrait ou remplacement dès la publication de la version `valide`.

### 6.3 Résumé « Ce qui change pour vous »

Pas de champ au contrat : à poser en clés i18n (web : `signup.whats_new.*` ; mobile : écran de consentement), texte des
fichiers `resume.*.md`, publié en même temps que les deux textes (SEC-02-R5). Les liens « Lire… » ouvrent les textes servis
par l'API.

## 7. Contrôles faits sur ces documents

- Aucun numéro d'article de loi : `grep -n -i "art\." docs/legal/*.md` ne rend rien ; la seule mention de la loi est son nom.
- Parité fr/en : même nombre de balises par paire de fichiers (CGU 19/19, politique 42/42, résumé 2/2), mêmes sections
  (15 sous-sections de politique de chaque côté), mêmes nombres dans chaque paire.
- Aucun prix, aucune devise, aucun secret dans les textes.
- Libellés d'écrans repris des fichiers i18n réels (pas de « Mes données » inventé pour le site), **sauf** le libellé de la case
  des rappels, qui est le libellé proposé par SEC-EM-01 §2 et pas encore livré : il est balisé (V-40).

## 8. Textes de registre prêts à coller (pour SEC-02-R1, BE-EM-03)

Même forme que `apps/api/src/users/data-registry.ts` (ASCII, sans apostrophe). T-01, T-03 et T-13 : textes déjà donnés par
`docs/security/rappels-email-conformite.md` §1, inchangés.

```ts
  {
    id: 'T-02', purpose: 'Suivi sanitaire et tenue de l elevage (animaux, lots, soins, rappels, stocks, ventes, depenses)',
    legal_basis: 'Execution du contrat (tenue de l elevage et calcul des rappels choisis par l eleveur)',
    data_categories: ['evenements_sante', 'rappels', 'vaccinations', 'ferme (nom, localite, GPS facultatif, gerant)', 'noms de clients et fournisseurs saisis', 'notes', 'personne d astreinte'],
    recipients: ['RecallFarm', 'veterinaire ou organisation designes (avec consentement, T-06)'],
    retention: 'Duree du compte ; a la suppression (EF-CON-04) : fermes fermees, nom remplace, lieu, GPS, gerant, notes, noms de tiers et astreinte effaces ; duree des fiches restantes sans lien avec la personne : PROVISOIRE, Q-RET-01 (suite)',
  },
  {
    id: 'T-07', purpose: 'Mesure d usage de l application (catalogue ferme d evenements)',
    legal_basis: 'Interet legitime (amelioration du service) ; opposition possible (a livrer avant le premier envoi d evenements, SEC-02-R2)',
    data_categories: ['evenements d usage lies au compte (user_id)', 'empreinte d appareil (device_id_hash)', 'horodatage'],
    recipients: ['RecallFarm'], retention: '24 mois (purge nocturne) ; effaces a la suppression du compte',
  },
  {
    id: 'T-14', purpose: 'Inscription sur le site et essai gratuit unique (demande d inscription, empreintes d essai, limitation des abus)',
    legal_basis: 'Execution du contrat (un essai par personne, CGU) ; a defaut interet legitime (lutte contre la fraude) ; base a confirmer par le DPO',
    data_categories: ['demande d inscription (telephone, adresse e-mail, nom, langue, choix de consentement, hache du mot de passe)', 'empreintes HMAC du telephone prouve et de l adresse prouvee', 'compteurs par IP, tranche de numeros et adresse'],
    recipients: ['RecallFarm'],
    retention: 'signup_requests : 24 h apres creation ; compteurs : 24 h au plus ; trial_grants : 24 mois apres la plus tardive de fin d essai et suppression du compte (SEC-01-R7) ; cle HMAC hors base et hors sauvegardes',
  },
```

T-08 : ajouter à `retention` la phrase `'Journaux applicatifs (Loki) : 14 jours, numero et adresse masques ; journaux bruts
des conteneurs et de nginx : duree a fixer (SEC-02-R11)'`.

T-02 : ajouter aux `data_categories` `'numero de puce et photo (chien)'`, `'mesures des capteurs (telemetry)'` ; durée des
mesures à fixer (E-19). T-03 : ajouter `'reponses entrantes par SMS et USSD (confirmation, mortalite)'` (E-19). Nouvelle ligne
à rédiger seulement si la case est gardée : WhatsApp (destinataire Meta, transfert), au choix du PO (Q-SEC02-06).
