# lib/core — socle mobile

Socle Flutter de RecallFarm (proprietaire : mobile-socle). Vue d'ensemble, synchro, droits et version minimale :
`apps/mobile/README.md`. Ce fichier decrit les services que les ecrans consomment.

## Services pour les ecrans, P1.4 mobfin

Tous sont des providers Riverpod de `core/data/providers.dart`, construits a partir des singletons deja injectes
par `main.dart` (rien a cabler). Les tests de widgets les remplacent par des faux (`overrideWithValue`).
Contrats : `docs/contracts/inscription-essai.openapi.json` (0.5.0), `docs/contracts/auth-mot-de-passe.openapi.json`
(0.2.0), `apps/api/openapi.json`.

| Provider | Type | Pour | Tache |
|---|---|---|---|
| `trialClientProvider` | `TrialClient` | « Demarrer mon essai gratuit » (E50, bandeau de lecture seule, preavis) | MS-07 / ME-03 |
| `heldEntriesProvider` | `FutureProvider<List<HeldEntry>>` | liste « Saisies en attente de paiement » (Reglages) | MS-03, MS-06 / ME-02 |
| `heldCountProvider` | `FutureProvider<int>` | compteur de ces saisies | MS-03 / ME-02 |
| `readOnlyEventsProvider` | `ReadOnlyEvents` | message et action « Payer / Essai » a chaque ecriture refusee | tache 5 / ME-01 |
| `passwordAuthClientProvider` | `PasswordAuthClient` | connexion identifiant + mot de passe, creer mon mot de passe, ajouter mon adresse, suppression du compte, mot de passe oublie | MOB-MDP-01 |
| `purgeNoticeProvider` | `StreamProvider<PurgeNoticeView?>` | preavis de suppression en cours (source de `pendingPurgeNoticeProvider`) | MS-09 / ME-04 |
| `purgeNoticeClientProvider` | `PurgeNoticeClient` | accuse d'affichage du preavis de suppression | ME-04 |
| `analyticsProvider` | `AnalyticsService` | evenements d'usage des ecrans et interrupteur « Mesure d'usage » (desinscription serveur) | EF-ANA-01, MS-08 / ME-05 |
| `writeGateProvider` (existant) | `WriteGate` | verrou local par ferme ; borne aussi le compte provisoire | MS-02, MS-04 |
| `syncEngineProvider` (existant) | `SyncEngine` | `held` (compteur), `rightsChanged()` apres un paiement confirme | MS-03 |

### Essai : `TrialClient.startTrial()` (MS-07)
`POST /v1/me/trial`. **En ligne seulement, jamais mis en file.** Ne leve jamais d'`ApiException` : rend un
`TrialStartResult` (classe scellee, `switch` exhaustif) :
- `TrialStarted(created, entitlements)` : 201 (`created` vrai) ou 200 (essai deja en cours, rien d'ecrit). Le jeton
  v2 est deja applique dans `EntitlementsService` (lecture seule levee), les saisies retenues sont relachees et une
  synchro est lancee. Afficher « Essai gratuit jusqu'au {last_day} inclus » depuis `entitlementsProvider.state.trial`.
- `TrialAlreadyUsed` : 409 `SIGNUP-TRIAL-USED` (« Votre essai gratuit a deja ete utilise. Choisissez une formule. »).
- `TrialUnavailable(reason)` : 422 `TRIAL-UNAVAILABLE` ; `reason` parmi `TrialUnavailable.reasons`
  (`pays_sans_essai`, `aucun_identifiant_prouve`, `compte_inconnu`, `fenetre_impossible`) : masquer le bouton.
- `TrialNeedsNetwork` : hors ligne, aucun appel (« Il faut du reseau pour demarrer l'essai »).
- `TrialRateLimited(retryAfter)` : 429. `TrialFailed(error)` : 401, 500, reponse inattendue.

### Saisies retenues : `heldEntriesProvider`, `heldCountProvider` (MS-03, MS-06)
Un changement renvoye dans `held[]` de `/sync/push`, ou une action en file qui recoit 403 `SUB-READ-ONLY`, reste
dans la file avec le statut `held` : ni rejete, ni tentative comptee, ni renvoye. `HeldEntry` : `entity`
(`_action` pour un appel REST), `entityId`, `farmId`, `reason` (`essai_termine`, `abonnement_termine`,
`aucun_droit`), `method` et `path` pour une action. Retour en file (`pending`) par
`SyncEngine.rightsChanged()` : appele par `TrialClient` apres un essai, a appeler par l'ecran de paiement quand le
paiement est confirme ; la synchro relache aussi d'elle-meme quand les droits de la ferme permettent a nouveau
d'ecrire ou que les droits signes changent. Ces saisies ne comptent pas dans `pending` (pastille de synchro) mais
comptent dans `SyncEngine.unsent` / `unsentSyncProvider` (en attente + retenues) : avertissement de deconnexion et
ecran de mise a jour. **Deconnexion** : `AppSession.signOut()` refuse (`HeldEntriesNotDiscarded`, rien efface) tant
que des saisies sont retenues ; `signOutDiscardingHeld(confirmed: n)` apres confirmation explicite de l'eleveur
(`n` = nombre montre ; s'il y en a davantage, nouveau refus et le dialogue redemande).

### Actions bloquees par le serveur : `stuckActionsProvider` (revue C2)
Une action en file qui recoit une 5xx (hors 503) reste en file, sans tentative comptee ni rejet. Au-dela de 8 echecs
ET 24 h depuis le premier, elle est « bloquee » : toujours essayee a chaque cycle, elle ne fait plus echouer la synchro
(la synchro finit, son heure avance, les taches d'apres synchro tournent) ; `SyncEngine.stuck` la compte et
`stuckActionsProvider` la liste (Reglages). Elle repart d'elle-meme quand le serveur repond. 429, 503 et 409 SYNC-BUSY
n'ont pas de seuil.

### Lecture seule centralisee : `readOnlyEventsProvider` (tache 5)
`ReadOnlyEvents` recoit chaque ecriture refusee : par `WriteGate.ensure` (source `localGate`, rien n'a ete ecrit) et
par tout appel direct qui recoit 403 `SUB-READ-ONLY` (source `server`). Les ecrans n'attrapent plus
`ReadOnlyException` un par un :
- ecouter `events` (flux) pour un message ponctuel, ou `last` / `count` (ChangeNotifier) pour un bandeau ;
- envelopper une ecriture : `await ref.read(readOnlyEventsProvider).run(() => repo.saveX(...))` rend `null` si
  elle est refusee (deja annoncee), relance toute autre erreur ;
- `ReadOnlyEvent.messageKey` : `read_only_blocked` (« Vos donnees restent visibles. Payez pour continuer a saisir. »)
  ou `provisional_write_closed` (compte provisoire au-dela de sa fenetre, MS-04).
Le rejeu des actions en file par la synchro n'annonce rien (retenue silencieuse, voir ci-dessus).
Branche dans l'application : `AppShell` (coquille des onglets) contient un `ReadOnlyListener` sur
`ReadOnlyEvents.shared` (snack bar a chaque refus ; `onEvent` la remplace pour un bandeau ou des actions) et
`main.dart` installe `installReadOnlyErrorHook` : une `ReadOnlyException` qu'aucun ecran n'attrape est annoncee, jamais
une erreur non geree.

### Connexion par mot de passe : `PasswordAuthClient` (MOB-MDP-01, D-13 phase 3)
Rend un `AuthResult` scelle. **Connexion sans oracle** : toute reponse 401 donne `AuthInvalidCredentials`, un seul
texte (`auth_login_invalid`).
- `login(identifier:, password:)` : numero E.164 (`+` et 8 a 15 chiffres) ou adresse e-mail. Succes : jetons dans
  le `TokenStore` securise, session ouverte, profil et droits appliques, synchro lancee ; `AuthOk(user)`.
  Autres : `AuthUnconfirmed` (403 `AUTH-EMAIL-UNVERIFIED`, sans bouton de renvoi), `AuthInactive`,
  `AuthInvalidInput(fields)`, `AuthRateLimited`, `AuthNeedsNetwork`, `AuthFailed`.
- `createPassword(newPassword:, currentPassword:)` : « Creer mon mot de passe » apres une connexion par code
  (sans `currentPassword`, connexion de moins de 15 min sinon `AuthReauthRequired`) ou changement.
  `AuthPasswordPolicy(reason)` : `too_short`, `too_long`, `too_common`, `contains_identifier`.
- `addEmail(email:, currentPassword:)` : un lien est envoye ; reponse identique dans tous les cas.
- `deleteAccount(password:)` (ou `otpCode:`) : `DELETE /v1/me`, 202 suppression programmee.
- `forgotPasswordUri` : page web `{PUBLIC_WEB_URL}/mot-de-passe-oublie` (defaut `https://recallfarm.com` ; une valeur
  qui n'est pas une URL `https://` avec un hote retombe sur ce defaut), a ouvrir avec `url_launcher`.

### Preavis de suppression : `purgeNoticeProvider` (MS-09) et `PurgeNoticeClient` (ME-04)
Source (Q-MOBFIN-E01, `x-purge-notice-source` d'inscription-essai 0.5.0) : `GET /v1/me` -> `purge_notice`
(`PurgeNoticeView | null`). Le moteur de synchro applique chaque `/me` a `PurgeNoticeSource`
(`core/session/purge_notice_source.dart`) : la derniere valeur est gardee en kv (`purge_notice.current`) pour
l'affichage **hors ligne a chaque ouverture**, effacee quand `/me` rend `null` (essai demarre, passe close) et a la
deconnexion ; champ absent (serveur anterieur a 0.5.0) : rien ne change ; valeur hors contrat : effacee (jamais un
preavis invente). `/me` est lu au premier cycle reussi de chaque ouverture, puis toutes les 6 h (et a chaque
synchro manuelle, dont celle qui suit `POST /v1/me/trial`).

Pour l'ecran (ME-04) : `ref.watch(purgeNoticeProvider).valueOrNull` -> `PurgeNoticeView?` avec `runId` (a passer
tel quel a `markSeen`) et `deleteNotBefore` (YYYY-MM-DD, date du pays ; texte « pas avant le {date} », jamais une
date certaine). Chargement = `null` : rien d'affiche, rien d'accuse. Le provider n'emet que si le preavis change.

Accuse : `markSeen(runId)` quand le message est **effectivement affiche** ; une seule fois par passe (`wasSeen(runId)`) ;
hors ligne : action en file renvoyee avec `X-RF-Replay: 1`.

### Mesure d'usage : `AnalyticsService` et `UsageRecorder` (EF-ANA-01, MS-08)
Contrat : `docs/contracts/analytique-usage.openapi.json` 0.1.0. **Desactivee par defaut** (Q-MOBFIN-05, tranchee par
securite-conformite) : rien n'est enregistre ni envoye tant que l'eleveur ne l'a pas activee (`setEnabled(true)`,
ecran des reglages) ; le choix est celui d'une personne (efface a la deconnexion).

- **Catalogue ferme** (`core/analytics/analytics_catalogue.dart`, `AnalyticsEvent`) : memes noms et memes cles de props
  que le contrat et `EVENT_CATALOGUE` du serveur (test de contrat `tests/contract/analytique-usage`, test
  `analytics_service_test.dart`). Valeurs scalaires courtes (ensemble ferme, compteur borne, booleen, code d'ecran
  `E00`) ; tout le reste est refuse (`track` rend false). Aucun identifiant d'appareil envoye.
- **Tampon hors ligne unique par base** (`UsageRecorder.of(db)`, kv `analytics.buffer`, 200 evenements au plus, les
  plus anciens tombent) : le moteur de synchro, `PasswordAuthClient` et `AnalyticsService` y ecrivent sans course.
  L'interrupteur kv (`analytics.enabled`) est relu a chaque evenement.
- **Envoi** : le moteur de synchro envoie le tampon (une requete, `POST /v1/analytics/events`) a la fin de chaque cycle
  reussi. Garde sur tout echec (reseau, 422, 5xx : revue m4/A3) sauf 403 `ANALYTICS-OPT-OUT` : interrupteur coupe,
  tampon efface, aucun PATCH (le serveur le sait deja).
- **Desinscription serveur** : chaque choix explicite (`setEnabled`) met en file `PATCH /v1/me
  {analytics_opt_out: !value}` dans la meme transaction que l'interrupteur, rejouee dans l'ordre par la synchro
  (le dernier choix gagne, meme hors ligne). Lecture seule : l'action est retenue (MS-06) jusqu'a l'exception BB-07.
- **Evenements du socle** (rien a brancher) : `app_opened {cold: true}` au demarrage du moteur, `app_backgrounded` a la
  mise en arriere-plan, `app_opened {cold: false}` au retour **apres** une mise en arriere-plan (pas pour un volet de
  notifications) ; `sync_completed {pushed, pulled, held, duration_ms}` pour un cycle reussi qui a echange des donnees
  ou demande par l'eleveur (pas les cycles periodiques vides, 2G) ; `login {method: password}` apres
  `PasswordAuthClient.login` reussi. `login {method: otp}` : a tracer par l'ecran de connexion par code (ME-05,
  docs/plan/requests.md).
- **Pour les ecrans (ME-05)** : `ref.read(analyticsProvider).track(AnalyticsEvent.screenView, {'screen': 'E50'})`, etc.
  ; `analyticsProvider.enabled` et `setEnabled(bool)` pour l'interrupteur des reglages.

### Compte provisoire (MS-04, EF-AUT-02)
`AppSession.provisionalCreatedOn` (date de l'appareil a la creation). `writeGateProvider` refuse toute saisie a partir
de 00:00 (fuseau de l'appareil) du lendemain de « creation + `duration_days` » de l'objet `trial` resolu (pack embarque
compris) ; « Fait » reste permis ; le refus passe par `ReadOnlyEvents` (`messageKey` = `provisional_write_closed`).
**Risque accepte (horloge)** : la fenetre se lit sur l'horloge du telephone ; reculer l'heure la prolonge. La borne
reste la synchro suivante : le compte provisoire n'a aucun droit signe, le serveur decide (lecture seule, `held[]`) a
la premiere synchro et, ensuite, « maintenant » ne recule jamais sous la derniere heure serveur vue.

### Non livre faute de contrat (voir `docs/plan/requests.md`)
Preferences de notification par canal et heures calmes (EF-NOT-01), interrupteurs de fonctionnalite
(`GET /v1/feature-flags` sans schema de reponse, EF-ANA-04).

## Demarrage et indicateur de chargement (D-16, 2026-12-10)

`main.dart` affiche tout de suite `StartupGate` (`core/startup/startup_gate.dart`) : la premiere image est l'ecran
de chargement (meme bleu, meme marque de 72 dp au meme endroit que le splash natif `drawable/splash_mark.xml`),
pendant que `bootstrap()` (`core/startup/bootstrap.dart`) construit le socle, puis un fondu de 250 ms mene a
l'application. Aucune attente artificielle ; une erreur d'initialisation affiche « RecallFarm n'a pas pu demarrer »
et « Reessayer ».

- Trousseau : un seul `readAll` (`readSecureSnapshot`) sert la cle de la base, son marqueur et les jetons. Un secret
  absent de l'instantane (ou un instantane absent) est relu directement (`LocalDb.readSecret`). Une nouvelle cle de
  base n'est generee que si le fichier de base n'existe pas (`LocalDb.resolveKey`) : base presente et trousseau sans
  cle (repli silencieux de flutter_secure_storage 9.2 sur des preferences non chiffrees) = rien d'ecrit, erreur et
  « Reessayer », jamais une cle neuve qui ecraserait la vraie au lancement suivant.
- Echec du demarrage : ce qui etait lance (dates, notifications, connectivite) est attendu, puis libere ; la base
  ouverte est refermee ; `ConnectivityService.start` ne s'abonne jamais apres `dispose`.
- Ordre : dates, notifications et connectivite pendant l'ouverture de la base ; session, droits et packs ensemble
  ensuite ; `SyncEngine.start(syncNow: false)` : retour au premier plan, retour du reseau et minuterie ne lancent
  aucune synchro tant que `startDeferred()` n'est pas appele, apres la premiere image de l'application
  (`AppServices.startBackgroundWork`). Aucune attente reseau au demarrage.
- `MainActivity` precharge les primitives Tink et le keystore Android pendant le demarrage du moteur (aucune cle
  lue ni creee ; `proguard-rules.pro` garde leurs noms en release) et expose `reportFullyDrawn` (canal
  `app.recallfarm/startup`) : Android journalise « Fully drawn » quand l'application est affichee.
- `StartupTrace` chronometre chaque etape (`[startup] ...` en debug et profile, rien en release ; la base y est
  branchee par le crochet `LocalDb.trace`, sans dependance de `core/db` vers `core/startup`) ; mesure :
  `integration_test/scripts/measure_startup.sh`.

`RfLoader` (`core/widgets/loader.dart`) : le logo qui respire (1 -> 1,15) et dont le point fait le tour des cercles
en 1,4 s, immobile si « reduire les animations ». Reutilisable comme indicateur de chargement (`size`,
`semanticsLabel`). Les trois `CircularProgressIndicator` restants (bouton occupe de `PillButton`, E42 certificat,
E50 abonnement) ne sont pas remplaces : le logo citron disparait sur un bouton citron et ces ecrans ont des goldens.
