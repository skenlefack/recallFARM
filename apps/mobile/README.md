# RecallFarm — application mobile (Flutter)

Application éleveur **hors ligne d'abord** (volaille + chiens, Afrique francophone), Android d'abord.
Flutter 3.38 (local et CI) / Dart 3.x, Riverpod 2, go_router 14, SQLCipher, **aucune génération de code**.

> Compilé et exécuté depuis le lot P0.1 : `flutter analyze` 0, `flutter test` vert, APK release par ABI
> < 25 Mo, tests d'intégration sur émulateur. Build release, signature, taille et mesures : **§ 9**.

---

## 1. Bootstrap

Les dossiers de plateforme ne sont pas versionnés. Depuis `apps/mobile` :

```bash
flutter create --platforms=android,ios --org app.recallfarm --project-name recallfarm .
flutter pub get
flutter analyze
flutter test
```

`flutter create .` n'écrase ni `lib/`, ni `test/`, ni `pubspec.yaml` (le fichier `test/widget_test.dart`
existe justement pour que le gabarit « compteur » ne soit pas généré). La CI du dépôt fait la même chose
(`test -d android || flutter create --platforms=android ...`).

### Android — à ajouter après `flutter create`

`android/app/src/main/AndroidManifest.xml` (dans `<manifest>`) :

```xml
<uses-permission android:name="android.permission.INTERNET"/>
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>
<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>
<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM"/>   <!-- facultatif : l'app planifie en « inexact » -->
<uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT"/> <!-- alerte critique plein écran -->
<!-- <uses-permission android:name="android.permission.CAMERA"/>  si mobile_scanner est ajouté (scan de puce / QR) -->
```

et dans `<application>` (récepteurs de flutter_local_notifications pour la replanification au redémarrage) :

```xml
<receiver android:exported="false" android:name="com.dexterous.flutterlocalnotifications.ScheduledNotificationReceiver"/>
<receiver android:exported="false" android:name="com.dexterous.flutterlocalnotifications.ScheduledNotificationBootReceiver">
  <intent-filter>
    <action android:name="android.intent.action.BOOT_COMPLETED"/>
    <action android:name="android.intent.action.MY_PACKAGE_REPLACED"/>
  </intent-filter>
</receiver>
```

Pour un serveur de dev en HTTP (`http://10.0.2.2:8080`), ajouter `android:usesCleartextTraffic="true"` sur
`<application>` **en debug uniquement** (ou un `network_security_config` limité à 10.0.2.2 / IP du poste).

`android/app/build.gradle.kts` (versionné) : desugaring (flutter_local_notifications 17), Java 17,
`minSdk = flutter.minSdkVersion` = **24 (Android 7)** — le dossier 08 vise Android 8 (API 26) ; Android 6
(API 23) ne compile plus avec url_launcher_android 6.3.30 (Q-MOB-01, tranché le 10/11/2026 : Android 7 minimum) —,
bibliothèques natives compressées, signature release lue hors dépôt (§ 9).

APK léger (ENF-PER-04 ≤ 25 Mo) : `flutter build apk --release --split-per-abi` (§ 9).

### iOS (plus tard)
`Info.plist` : rien d'obligatoire pour le MVP ; `NSCameraUsageDescription` si un scanner est ajouté.

## 2. Lancer contre la pile docker locale

```bash
# à la racine du dépôt
docker compose up -d          # gateway nginx :8080 → /v1 → api
(cd apps/api && npm run seed) # comptes de démo (OTP_DEV_ECHO=true renvoie dev_code)

# émulateur Android
cd apps/mobile
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8080/v1
# appareil réel sur le même Wi-Fi
flutter run --dart-define=API_BASE_URL=http://192.168.1.20:8080/v1
```

Compte de démo : `+237 690000001` (Marthe, Pro). En debug, le code OTP renvoyé par l'API (`dev_code`)
s'affiche sous le champ.

### `--dart-define`

| Clé | Défaut | Rôle |
|---|---|---|
| `API_BASE_URL` | `http://10.0.2.2:8080/v1` | base de l'API (gateway) |
| `APP_VERSION` | `0.2.0` (= `version:` de pubspec sans build, test `app_version_test`) | version envoyée dans `X-RF-App-Version` (MS-05) |
| `UPDATE_URL` | fiche Play Store `app.recallfarm.recallfarm` | lien « Mettre à jour » si le 426 ne donne pas `update_url` |

### Polices (embarquées, ADR-008)
Bricolage Grotesque (titres 600/700/800), IBM Plex Sans (texte 400–700) et IBM Plex Mono (chiffres
400–600) sont **embarquées** dans `assets/fonts/` (TTF statiques, sous-ensemble latin Fontsource 5.3.0,
SIL OFL 1.1, ~500 Ko ; licences dans `assets/fonts/OFL-*.txt`, affichées par `showLicensePage`).
Aucun téléchargement au premier lancement. Un glyphe hors sous-ensemble bascule sur la police système.
`google_fonts` a été retiré : `GoogleFonts.getFont(nom)` gardait la table des ~1 500 familles dans le
binaire (libapp.so arm64 16,1 → 8,5 Mo).

## 3. Architecture

```
lib/
  main.dart / app.dart          amorçage, injection (ProviderScope overrides), MaterialApp.router, i18n
  core/
    config/      AppConfig (dart-define)
    theme/       jetons extraits des maquettes (RfColors, RfRadii, RfSpace), typographie, thèmes sombre + crème
    i18n/        S / context.tr() — tables fr (source) + en, sans codegen ; libellés métier depuis les packs
    router/      go_router + garde d'onboarding (onboardingRedirect)
    api/         ApiClient (dio, Bearer, refresh « single-flight », capture de l'heure serveur), TokenStore
    db/          LocalDb (sqflite_sqlcipher) : tables synchronisées + outbox + kv + param_packs
    sync/        SyncEngine (push/actions/pull/params), ConnectivityService
    params/      moteurs purs Dart : expr/ (CEL MVP), resolution, form_engine, reminder_engine, inbreeding,
                 signature (Ed25519), params_repository (packs embarqués + manifeste signé)
    entitlements/ droits signés v2 (JWS Ed25519) lus par le moteur MP-02 par ferme, porte d'écriture (MS-01, MS-02)
    notifications/ rappels locaux J-7/J-1/J/J+3 à 08:00 + alerte critique
    data/        modèles, FarmRepository, ReminderService (fusion moteur + serveur), providers Riverpod
    widgets/     composants des maquettes (PillButton, Panel, KpiTile, Sparkline, ChevronRow, RfChip…),
                 glyphes redessinés depuis les SVG, barre de navigation
  features/      un dossier par écran (voir tableau §5)
assets/packs/    copie des packs de packages/params (premier lancement hors ligne ; test de dérive)
test/engines/    vecteurs communs (../../packages/params/vectors/*.json) + form engine + consanguinité
test/widgets/    renderer de formulaires, accessibilité 360×640 ×1.3, garde d'onboarding
```

Les moteurs de `lib/core/params/` (hors `params_repository.dart`) n'importent pas Flutter.

### Espèce d'un sujet (R-SPEC-8, ENGINES.md §4.3 et §4.6)
Le code ne connaît aucune espèce : les modèles (`Batch`, `Dog`) ne portent que la colonne brute
(`Subject.speciesColumn`). L'espèce se lit par ferme avec `ref.watch(subjectSpeciesProvider)`
(`lib/core/data/species.dart`, `SubjectSpecies`), construit sur la résolution de la ferme, ses spéculations et
les packs de son **dernier manifeste** (`ParamsRepository.availableFor(farmId)`) :
- `species.of(subject)` : lot (ou animal) = colonne renseignée, sinon `entityOf('batch')` ; chien =
  `entityOf('dog')`, filière de repli comprise (`from: base`) ; inconnue = `null` (aucun protocole, une ligne de
  journal par type), jamais d'espèce par défaut ;
- `species.entity(type)` (`EntityDecl` : `species`, `validityRule`, `pack`, `source`, `from`),
  `species.forType(type, column:)` pour un nouveau sujet, `species.paramVersionFor(type)` (RG-PAR-03 :
  `+pack@version` du repli) ;
- `Subject.toContext(species:)`, `ReminderService.protocolFor(res, s, species)` et `ReminderService.build(species:)`
  prennent l'espèce résolue.
Le provider n'est pas reconstruit à chaque écriture en base : la même instance est gardée tant que la résolution
(mise en cache par `ParamsRepository` jusqu'à un changement de packs ou de manifeste) est la même.
**Ordre de déploiement** : l'API v5 (R-SPEC-1 : manifeste avec la filière de repli du chien) avant l'appli v5 ;
avec un manifeste plus ancien, le chien d'une ferme sans filière canine n'a plus d'espèce (voir
`docs/DEPLOIEMENT.md` §9). Tests : `test/core/data/subject_species_test.dart`, `subject_species_real_packs_test.dart`.
**Écrans (R-SPEC-9)** : `lib/features/species_ui.dart` regroupe ce que les écrans partagent. `farmSpeciesProvider` est `subjectSpeciesProvider` pour la ferme COURANTE (en chargement juste après un changement de ferme, jamais l'espèce de l'ancienne), `SpeciesGate` / `SpeciesErrorView` donnent le chargement et l'erreur avec réessai (jamais un squelette sans fin), `freshSpecies(ref)` relit l'espèce avant toute écriture (sujet, journal, acte, vente, généalogie : rien n'est écrit sans espèce résolue), `validityDisease(species, type)` donne la maladie de `validity_rule`, `primoStep` l'étape après laquelle court la récurrence, `farmHasEntity(species, type)` conditionne pastilles, menu généalogie et calendrier d'installation. Une espèce `null` veut dire « inconnue » : `findForm(res, type, null)` ne rend aucun formulaire, listes de maladies et de stocks vides, message `err_species_unknown` à la création. Textes propres : `kSpeciesStringsFr/En` (`trSp`). Tests : `test/widgets/species_screens_test.dart`, `species_actions_test.dart`.

### Moteur de formulaires
`FormEngine` (pur Dart) évalue `visible_if`, `required_if`, les champs `computed`, `min/max/pattern`, le
format puce (15 chiffres) et mappe vers l'entité via `maps_to` (`name` → racine, `attributes.x` → attributs ;
un champ sans `maps_to` va dans `attributes.<code>`). Les valeurs saisies sont normalisées (« 1 512 »,
« 34,2 ») avant d'être exposées aux expressions sous `log.*` (journal) ou `subject.*` (lot/chien).
`FormRenderer` affiche : texte, entier (+ `widget: stepper`), décimal avec unité, date, liste
(menu ou `widget: chips`), booléen, calculé (affiché sous le premier champ qu'il référence — « Taux de ponte
calculé » sous les œufs, comme la maquette), puce RFID, `subject_ref`, et les champs remplis par un capteur
(eau « du compteur connecté »).

## 4. Hors ligne et synchronisation

- **Stockage** : SQLCipher ; clé aléatoire de 256 bits générée au premier lancement et rangée dans le
  Keystore via flutter_secure_storage. Chaque entité synchronisée a sa table :
  `id, farm_id, subject_type, subject_id, date_key, data (JSON), created_at, updated_at, deleted_at,
  sync_version, client_rev, dirty, dirty_fields`.
- **Écriture locale** (transactionnelle) : `client_rev + 1`, champs modifiés ajoutés à `dirty_fields`,
  une ligne `outbox` par entité (la dernière version remplace la précédente). Les agrégats dérivés
  (`current_count`, `rabies_*`, `inbreeding_*`, montants dérivés) et le sac local `_local` ne sont jamais poussés.
- **Push** `POST /sync/push` : lots de 200, triés parents d'abord (farms → batches/dogs → journaux, actes,
  tâches, stocks, ventes, dépenses), puis par séquence. Corps gzip (>= 1 Ko) ; `data` sans `id` (c'est l'`id`
  du changement) ni `created_at` (fixé par le serveur). `applied` → `sync_version` + nettoyage si aucune
  modification locale plus récente, et fusion de `server_fields` (colonnes calculées par le serveur ; si la
  ligne a été modifiée pendant l'envoi, seulement les champs non modifiés). Les colonnes `*_minor` du serveur
  (accusé, fusion de conflit, pull) **remplacent** la carte monétaire locale du même nom (`amount`,
  `unit_price`, `cost`, `unit_cost`...). 409 `SYNC-BUSY` ou 503 de l'API (sur le push, les actions, le pull ou
  `/me`) → le cycle s'arrête et le même lot repart plus tard : attente = max(`Retry-After`, recul 5 s, 10 s,
  20 s...) + 0 à 20 % d'aléa, plafonnée à 15 min (le plafond l'emporte sur un `Retry-After` plus long) ;
  aucune synchro (minuteur, retour réseau, tirer pour rafraîchir) ne part avant la fin de l'attente ; jamais
  rejeté ni compté comme un échec ; après 10 min d'affilée, état « erreur » et texte `sync_server_busy`.
  `Retry-After` en date HTTP est mesuré par rapport à l'en-tête `Date` de la réponse (plancher 5 s). Un 503 sans
  corps d'erreur de l'API ni `Retry-After` (portail captif, proxy) est traité comme une panne réseau. `conflicts` → `merged_data` appliqué (si l'id fusionné diffère — journal
  (sujet, date) — la ligne locale est remplacée) ; `rejected` → ligne marquée, visible dans Réglages.
- **Actions** : les appels REST hors entités (confirmer/reporter/annuler un rappel, acquitter/résoudre une
  alerte, consentements) sont mis en file (`entity = _action`) et rejoués dans l'ordre.
- **Pull** `GET /sync/pull?since=&entities=&limit=500&device_id=` en boucle tant que `has_more`, curseur
  `server_version` en kv. Avec `device_id` (le même qu'au push), le serveur ne renvoie pas les lignes que
  l'appareil vient de pousser à leur version acquittée (2G : 500 changements = 1,6 Ko au lieu de 30 Ko). Un champ local encore « sale » l'emporte jusqu'à son push (le serveur arbitre ensuite
  par champ) ; un rappel confirmé localement l'emporte sur `manque`/`envoye`.
- **Déclencheurs** : retour du réseau, toutes les 15 min au premier plan, reprise de l'app, manuel (tirer pour
  rafraîchir, bandeau « N saisies… », Réglages). Échec → nouvel essai avec délai croissant (30 s → 15 min).
- **Paramètres** : packs embarqués (confiance APK) + `GET /params/manifest` ; chaque nouvelle version est
  téléchargée et **vérifiée Ed25519** avec la clé `GET /params/public-key` mise en cache à la connexion ;
  résolution recalculée et mise en cache par exploitation.
- **Rappels** : calculés sur le téléphone par le moteur partagé (protocole résolu + actes), fusionnés avec les
  rappels serveur (même clé `sujet:étape`) et les reports/annulations locaux ; notifications locales planifiées
  (J-7, J-1, J, J+3 à 08:00) → fonctionnent sans réseau. Le serveur envoie SMS/WhatsApp indépendamment.
- **Droits** : `entitlements.token` (JWS EdDSA) vérifié localement puis lu par la règle partagée MP-02
  (`essai` / `actif` / `grace` / `lecture_seule`), par ferme ; plus aucune formule gratuite codée (E3, E5).
  « Maintenant » ne peut pas être antérieur à la dernière heure serveur vue (en-tête `Date`, `server_time` signé).
  Détail et API des écrans : « Droits et lecture seule » ci-dessous.
- **Compte provisoire** : « Continuer hors ligne » crée un utilisateur local (UUID) ; tout fonctionne en local ;
  la vérification OTP ultérieure envoie `provisional_user_id`, puis la file est poussée.
- **Version minimale (MS-05, lot P1.4, avant `TRIAL_ENFORCEMENT=on`)** : chaque requête porte
  `X-RF-App-Version` (version de pubspec sans build) et `X-RF-App-Platform` (`android`/`ios`). Une réponse
  **426** ou `details.rule = APP-VERSION-UNSUPPORTED` ferme `VersionGate` (`lib/core/version/`), état gardé en
  kv `app.version_gate` (survit au redémarrage hors ligne, oublié quand la version installée change). La synchro
  passe en phase `upgradeRequired` : rien n'est envoyé sauf une sonde `GET /me` par cycle (minuteur, retour
  réseau, reprise) ; **la file n'est jamais touchée** (ni rejet, ni tentative, ni abandon, y compris pour une
  action en file qui reçoit 426) ; la sonde acceptée rouvre la porte et le cycle continue. L'écran « Mettez à jour
  RecallFarm » est **poussé par-dessus** l'écran courant (jamais de `go` : une saisie en cours reste intacte),
  affiché d'abord au démarrage d'une version refusée ; « Plus tard » (ou retour système) le masque jusqu'au
  prochain lancement, la saisie hors ligne continue. Pastille « Mise à jour requise », bandeau « N saisies seront
  envoyées après la mise à jour. » (ouvre l'écran). `VersionGate.shared` est l'instance par défaut du client, de
  la synchro et du routeur : `main.dart` n'a rien à câbler.
  Refus vus ailleurs que sur la synchro : un 401 dont le renouvellement `/auth/refresh` répond 426 remonte le
  426 (la session est gardée, `onSessionExpired` n'est pas appelé) ; un `rejected[]` du push portant la règle
  ne marque pas le changement ; dès que la porte est fermée, toute erreur API du cycle (hors réseau et « réessayer
  plus tard ») termine en `upgradeRequired` sans recul ; l'acquittement et la résolution d'alerte (seuls appels
  « en ligne d'abord » avec repli en file) vont en file sur 426, sans appel quand la porte est déjà fermée.
  La pastille et le bandeau suivent la porte elle-même (sonde en cours, hors ligne). La réponse de la sonde
  acceptée est appliquée comme profil (`GET /me` non relu dans le même cycle).
  **Version et numéro de build** : `pubspec.yaml` porte `version: x.y.z+n`. Seul `x.y.z` (constante
  `AppVersion.current`, ou `--dart-define=APP_VERSION`) est envoyé et comparé par le serveur au minimum ; le
  numéro de build `+n` (`versionCode` Android, `CFBundleVersion` iOS) ne sert qu'aux magasins et n'est jamais
  envoyé. Pour exiger une mise à jour, monter `x.y.z` (pas seulement `+n`) et changer `AppVersion.current`
  avec pubspec (le test `app_version_test` échoue sinon).

### Droits et lecture seule (lot P1.4, MS-01 et MS-02)

Contrat : `docs/contracts/inscription-essai.openapi.json` (`EntitlementsView`, `x-entitlement-token` v2,
`x-read-only-policy`), ADR-018 annexes A et C, D-11 points 4 et 6. Le serveur reste l'autorité (403
`SUB-READ-ONLY`, `held[]`) : la porte locale évite seulement à l'éleveur une saisie que le serveur refuserait.

**État (`entitlementsProvider`, `EntitlementsService.state`)** : recalculé à chaque lecture avec
`effectiveNow()` (un essai qui finit pendant l'utilisation passe en lecture seule sans resynchroniser).

| Champ | Sens |
|---|---|
| `status` | `essai`, `actif`, `grace`, `lecture_seule` (règle MP-02) ; `gratuit` (serveur sans essai : ancienne forme, ou `enforcement` off) ; `provisoire` (rien de vérifiable) |
| `readOnly`, `readOnlyReason`, `readOnlySince` | lecture seule du **compte** ; motif `essai_termine`, `abonnement_termine`, `aucun_droit` |
| `plan`, `planKey` | formule du droit qui décide ; quand les droits retombent à la formule gratuite d'un serveur sans essai (ou rien de vérifiable), la dernière formule gratuite renvoyée par le serveur (`decouverte` aujourd'hui, gardée en kv) ; null si rien n'est connu ; `context.tr(state.planKey)` donne le libellé (`plan_none`) |
| `features`, `has(f)`, `quotas` | fonctions et quotas **du droit signé** (aucune liste dans le code) ; en lecture seule, seuls les quotas d'envoi (`kSendingQuotas`) passent à 0 |
| `endsAt`, `expiresAt`, `graceUntil` | fin de la phase en cours ; échéance et grâce du droit |
| `trial` | `TrialInfo(expiresAt, lastDay, timezone)` : « Essai gratuit jusqu'au {lastDay} inclus » (date du pays, jamais recalculée ici) |
| `token` | `valid` ; `expired` (signature bonne, `exp` passé : droits lus, règle appliquée, écrans consultables) ; `absent` (vue v2 avec `enforcement` = `on` dont le jeton manque ou ne se vérifie pas avec la bonne clé : lecture seule, aucune fonction ; avec `enforcement` off ou absent : ancienne forme non vérifiée, écriture permise) ; `unsynced` (rien de vérifiable : rien reçu, clé publique pas encore en cache, ou clé en cours de relecture : écriture permise, aucune fonction payante ; MS-04 bornera le compte provisoire) |
| `legacy` | serveur sans essai : jeton v1, statut signé `gratuit`, ou vue sans marqueur v2 (`read_only`, `grants`) même non vérifiée : jamais lecture seule, fonctions seulement si le jeton est vérifié et la phase payée en cours |
| `enforced` | revendication signée `enforcement` = `"on"` ; `"off"` ou absente : jamais lecture seule (après la grâce : formule gratuite, comme le serveur) |
| `forFarm(farmId, owned:)` | état des droits qui gouvernent une ferme (un vétérinaire sans abonnement voit les fonctions de la ferme du client) |

**Clé publique (B1)** : `GET /params/public-key` donne la clé et son `kid` (`ParamsRepository.fetchPublicKeyInfo`,
`setPublicKey(key, kid:)`). Après `GET /me`, si le jeton ne se vérifie pas et que la clé manque ou que le `kid` du jeton
diffère de celui en cache (rotation), `needsKeyRefresh` est vrai et la synchro relit la clé une fois avant de conclure
`absent` ; un échec est journalisé et l'état reste `unsynced` jusqu'au cycle suivant.

**Horloge reculée** : « maintenant » vaut au moins la dernière heure serveur vue (en-tête `Date`, `server_time` signé) ;
reculer l'horloge du téléphone ne prolonge ni l'essai ni la grâce. Risque restant : un téléphone qui n'a jamais vu
l'heure du serveur après la fin de ses droits garde l'heure de l'appareil (borne basse seulement ; le serveur refuse
ou retient à la synchro).

**Porte d'écriture (`writeGateProvider`, `lib/core/entitlements/write_gate.dart`)** :

```dart
final gate = ref.read(writeGateProvider);
// Écran qui tient déjà la ferme (synchrone) : verrouiller un bouton.
final c = gate.checkFarm(farm, userId: session.userId);                  // saisie ordinaire
final done = gate.checkFarm(farm, userId: session.userId, action: WriteActions.reminderDone); // « Fait »
if (!c.allowed) { /* bandeau + bouton inactif, texte context.tr('read_only_blocked') */ }
// Par identifiant (lit le propriétaire dans la base locale) :
final c2 = await gate.check(farmId: id);
```

- `WriteCheck` : `allowed`, `scope` (`ferme` = droits de la ferme du jeton, `compte` = droits du compte, `serveur` =
  inconnu ici, permis, le serveur peut retenir ou refuser), `readOnly`, `status`, `reason`, `readOnlySince`.
- Règle (annexe C) : ferme présente dans le jeton : ses droits ; absente et possédée (créée hors ligne, ou sans
  propriétaire connu) : droits du compte ; absente et non possédée (`farms_truncated`, ferme partagée récente) : permis
  localement ; sans ferme (création de ferme) : droits du compte. Permis si pas en lecture seule, ou si l'action est
  dans `allowed_actions` du jeton **ou** `entitlement_policy.read_only_allowed_actions` des packs de la résolution ;
  tant que la résolution n'est pas chargée, l'énumération du contrat (`kContractReadOnlyActions` = `rappel_fait`) :
  « Fait » ne dépend jamais du chargement des packs.
- Hors porte, toujours permis (`x-read-only-policy.allowed_writes`, aucune API à appeler) : export, suppression du
  compte et sa rétractation, consentements, profil, paiement, départ d'une organisation ; acquittement et résolution
  d'alerte (sécurité des animaux, décision m11 : actions en file de `alert_actions.dart`, laissées permises).
- **Dépôts** : `FarmRepository` (fourni par `repositoryProvider`) passe chaque écriture par la porte de sa ferme
  (`saveFarm`, `saveSubject`, `saveDailyLog`, `saveHealthEvent`, `saveTask`, `completeTask`, `saveSale`,
  `saveExpense`, `saveStockMovement`) : refus = `ReadOnlyException` (`check`, `messageKey = read_only_blocked`),
  **rien n'est écrit ni mis en file**.
- **Rappels** (`lib/core/data/reminder_writes.dart`, appelé par `ReminderActions`) : `confirm` (« Fait ») enregistre
  l'acte avec l'action `rappel_fait` ; une consommation de stock passée en `stockMovement` n'est enregistrée (et liée par
  `stock_movement_id`) que si la ferme est en écriture, sinon elle est ignorée et la confirmation passe ; `snooze` et
  `cancel` sont des saisies ordinaires : `ReadOnlyException` en lecture seule, ni report local ni appel en file.
- Écrans (ME-01) : attraper `ReadOnlyException` autour des enregistrements, verrouiller report et annulation avec
  `checkFarm`, masquer la consommation de stock du formulaire d'acte en lecture seule (elle est déjà ignorée).
- **Risque connu jusqu'à ME-01** : les écrans n'attrapent pas encore `ReadOnlyException` ; en lecture seule (jeton v2,
  `enforcement` = `on` seulement), un enregistrement, un report ou une annulation de rappel lève une exception non
  attrapée (rien n'est écrit ni mis en file). Avec le serveur actuel (`enforcement` off ou absent, ancienne forme) la
  porte ne refuse jamais.

## 5. Écrans

| Code | Écran | Fichier |
|---|---|---|
| E01–E04 | spéculations, téléphone + OTP / compte provisoire, consentements, exploitation (+ calendrier type) | `features/onboarding/*` |
| E10 | Accueil (maquette MobileAccueil) | `features/home/home_screen.dart`, `home_data.dart`, `quick_entry_sheet.dart` |
| E11 / E12 / E14 | Cheptel, formulaire adaptatif lot/chien (+ dernière rage, pedigree), fiche lot | `features/livestock/*` |
| E13 | Journal du jour (maquette MobileJournal) | `features/journal/journal_screen.dart` |
| E20–E23 | Santé, détail de rappel, acte (vaccination/soin), certificat QR | `features/health/*` |
| E23 (EF-VAC-06) | Certificat PDF produit sur le téléphone (`certificate_pdf.dart`, contenu dans `certificate_compose.dart`), partagé par la feuille de partage Android (`certificate_share.dart`, `share_plus`, ADR-014). Hors ligne dès que le QR signé a été chargé une fois (cache `cert.<id>`, rafraîchi à chaque ouverture en ligne, jamais servi si la date de l'acte a changé, supprimé quand l'acte est modifié ou supprimé au pull). PDF construit dans un isolate, écrit dans `<tmp>/certs/`, partagé par son chemin puis supprimé ; dossier purgé à la déconnexion. Ni téléphone ni nom complet du propriétaire (initiales seulement), puce masquée ; libellés de maladie et validité viennent des packs / du serveur. | `features/health/certificate_*.dart` |
| E25–E27 | Ventes, dépenses, stocks | `features/economy/*` |
| E30 | Fiche chien (maquette MobileChien, thème crème) | `features/dogs/dog_profile_screen.dart` |
| E44 | Tâches | `features/tasks/tasks_screen.dart` |
| E16 | Généalogie (maquette MobileGenealogie) | `features/genealogy/genealogy_screen.dart` |
| E50 | Formules + mobile money | `features/subscription/subscription_screen.dart` |
| E65 | Mes données | `features/my_data/my_data_screen.dart` |
| E70 | Ferme en direct (maquette MobileFerme) | `features/farm_live/farm_live_screen.dart` |
| E72 | Alertes + alerte critique (maquette MobileAlerte) | `features/alerts/*` |
| E60 / — | Plus, Réglages (langue, synchro, saisies en attente de paiement, connexion : mot de passe et adresse, notifications, déconnexion) | `features/more`, `features/settings` |
| P1.4 mobfin | Bandeau d'essai, bandeau et verrou de lecture seule (« Fait » toujours permis), carte d'essai E50, « Démarrer mon essai gratuit », préavis de suppression (accusé à l'affichage), connexion par mot de passe (E02), suppression du compte par mot de passe (E65), filtres E20, « Archiver » (E14) et « Céder » (E30) | `features/access/*` (README du dossier), `features/livestock/subject_actions.dart` |

Accessibilité : cibles ≥ 48 dp (boutons, puces, pas-à-pas 52 dp), libellés `Semantics`, échelle de texte
plafonnée à 1,3 et mises en page testées à 360×640 (test `form_renderer_test.dart`).

## 6. Écarts documentés

1. **sqflite_sqlcipher au lieu de Drift + SQLCipher** (dossier 04 §2) : pas de génération de code exigée
   par le MVP. Le schéma est volontairement générique (colonnes de synchronisation + JSON).
2. **Navigation** : la maquette (Accueil · Cheptel · + · Ferme · Plus) prime sur le dossier 02
   (Accueil · Cheptel · Santé · Marché · Plus) ; Santé est dans « Plus » et dans la saisie rapide.
3. **Généalogie** : la maquette montre des porcins ; le MVP mobile n'a que des chiens (`dogs.sire_id/dam_id`),
   l'écran s'applique donc aux chiens (mêmes composants).
4. **Sortie de stock d'un acte** : l'app crée elle-même le mouvement `stock_movements` (lié par
   `stock_movement_id`) et **n'envoie pas** `consume_stock`, pour éviter un double décompte.
5. **Tâches récurrentes** : l'occurrence suivante est créée sur le téléphone à la validation (UUID client) ;
   le serveur ne doit pas en générer une seconde pour une tâche reçue par synchronisation.
6. **Dernière rage saisie à l'ajout d'un chien adulte** : enregistrée avec `protocol_step: rage_m3` si le chien
   n'a aucun acte rage (sinon le moteur ne produit pas de rappel récurrent pour un chien enregistré en cours de vie).
7. **Notifications** planifiées en mode *inexact* (pas besoin de l'autorisation d'alarme exacte) et à l'instant
   absolu « 08:00 heure du téléphone » (pas de dépendance `flutter_timezone`).
8. Fonctions V1/V2/V3 présentes dans les maquettes (facturation, signalement de suspicion, demande de
   vétérinaire, note vocale, caméra, commande d'équipement, planification de saillie) : boutons présents,
   message « prochaine version ».
9. Pas de capture GPS ni de scanner (dépendances `geolocator` / `mobile_scanner` non ajoutées).
10. **E10** : la fiche demande 3 indicateurs, la maquette MobileAccueil en montre 2 (taux de ponte, marge du mois) : la
    maquette prime (Q-MOBFIN-E04).
11. **E50** : la carte « Essai gratuit {n} jours » remplace Découverte (D-11) ; les formules `retired` des packs ne sont
    plus proposées hors ligne. **Préavis de suppression** : aucune source du message dans le contrat (Q-MOBFIN-E01) ;
    l'écran est prêt et n'affiche rien tant que le socle ne le fournit pas.
12. **Archiver un lot** = statut `terminee` ; un chien n'a pas d'état d'archive (Q-MOBFIN-E03) ; « Céder » ouvre la vente
    du chien, le statut `cede` est posé avec l'enregistrement de la vente (abandon : rien ne change) ; le transfert de la fiche à l'acheteur attend un contrat (requests.md).
13. **E02** : l'e-mail facultatif n'est pas demandé à la création par code ; il s'ajoute dans Réglages
    (« Ajouter mon adresse », lien de confirmation, D-13). La connexion par mot de passe est un second mode d'E02.
14. **E65** : un compte qui a un mot de passe confirme la suppression avec lui (D-13, BE-MDP-08a) ; le code SMS ne sert
    qu'à un compte dont on SAIT qu'il n'en a pas (profil inconnu : aucune action, revue M-1).

## 7. Hypothèses de contrat à aligner avec `apps/api`

- Pull : chaque changement `{entity, id, op?: upsert|delete, data, sync_version}` (le `deleted_at` dans `data`
  vaut aussi suppression).
- Signature des packs : `hash` = sha256 hex (préfixe `sha256:` toléré) des octets servis **ou** du JSON canonique
  (clés triées, sans espaces) du contenu ; `signature` = Ed25519 (base64/base64url) sur la chaîne `hash` UTF-8,
  sur les octets du hash, ou sur le JSON canonique — l'un des trois suffit. Corps de
  `/params/packs/:code/versions/:version` : le pack lui-même ou `{content:{…}, hash?, signature?}`.
- `GET /params/public-key` : `{public_key: base64(32 octets) | SPKI DER base64 | PEM}` ou JWK `{x}`.
- `entitlements.token` : JWS compact `alg: EdDSA`. v2 (`v: "2"` ou `grants` présent) : revendications de
  `x-entitlement-token` (`grants` = GrantClaimView avec `features` et `quotas`, `account`, `farms`, `allowed_actions`,
  `trial`, `server_time`, `exp`). Ancienne forme encore lue (mode `legacy`) : `{plan, features[], quotas, expires_at,
  grace_until}` (ou imbriquée sous `entitlements`), ou un statut signé `gratuit`.
- Rappels serveur : `{id, farm_id, subject_type, subject_id, protocol_step|step, disease, due_date, status, priority}`
  (rapprochés des rappels locaux par `subject_id:step`).
- Alertes : `{id, farm_id, severity, status, title?, message?, value, unit, housing_name?, duration_min?,
  opened_at, escalation:[{level, target, name?, phone?, at, done}]}`.
- `GET /farms/:id/live` tuiles : `metric` ∈ temperature, humidity, nh3, water|water_flow, water_level… ;
  `status` ∈ normal|ok|attention|critique ; `series` = nombres ou `{value}` ; `threshold?`.
- Montants : `unit_price` (ventes), `amount` (dépenses), `cost` (actes), `unit_cost` (stocks) au format
  `{amount_minor, currency}` ; `stock_movements.item_id` = code `stock_item` du pack.
- `health_events` n'ont pas de `farm_id` (rattachement par le sujet).
- `GET /plans` : lignes `{code|plan, monthly|price_monthly (Money ou nombre), yearly…, features[]}` ; repli sur
  les packs (`plan`, `plan_price`) hors ligne.
- Version minimale (MS-05, Q-MS05-01, demande à l'architecte dans `docs/plan/requests.md`) : en-têtes
  `X-RF-App-Version: x.y.z`, `X-RF-App-Platform: android|ios` ; refus = HTTP 426, ErrorView `BUSINESS_RULE`,
  `details {rule: APP-VERSION-UNSUPPORTED, min_version, platform, update_url?}`, sur toutes les routes `/v1`
  dont `GET /v1/me` (sonde).

## 8. Vérifications au premier `flutter analyze` / `flutter test`

- [ ] Versions résolues : `flutter_riverpod 2.5`, `go_router 14`, `dio 5.4`, `sqflite_sqlcipher 3.1`,
      `flutter_secure_storage 9`, `connectivity_plus 6` (`List<ConnectivityResult>`), `flutter_local_notifications 17`
      (`zonedSchedule(… androidScheduleMode:, uiLocalNotificationDateInterpretation:)`,
      `requestNotificationsPermission()`), `timezone 0.9`, `intl 0.19` (doit correspondre à flutter_localizations),
      `qr_flutter 4.1` (`QrImageView`, `QrEyeStyle`, `QrDataModuleStyle`), `cryptography 2.7` (`Ed25519().verify`),
      `google_fonts 6.2`, `url_launcher 6.3`, `uuid 4`.
- [ ] `GoogleFonts.getFont('Bricolage Grotesque')` : famille présente dans la version installée ? (sinon repli système,
      sans erreur, ou embarquer la police).
- [ ] API Flutter 3.24 : `ColorScheme.surfaceContainerHighest`, `WidgetStateProperty`, `DialogTheme`,
      `TextScaler.clamp`, `DropdownButtonFormField.value`, `Color.withOpacity` (non déprécié en 3.24).
- [ ] Portée des variables dans les `switch` (blocs `{}` ajoutés là où des noms se répètent) et typage de
      `num.clamp` (conversions explicites ajoutées).
- [ ] Promotion de type dans les fermetures : les endroits sensibles utilisent des copies `final` ; vérifier
      qu'aucun `!` n'est signalé « unnecessary_non_null_assertion ».
- [ ] `sqflite_sqlcipher/sqflite.dart` exporte bien `getDatabasesPath`, `ConflictAlgorithm`, `Transaction`.
- [ ] Les tests lisent `../../packages/params/vectors/*.json` et `assets/packs/*.json` : lancer `flutter test`
      depuis `apps/mobile`. `bundled_packs_test` échoue si les packs embarqués divergent
      (`cp ../../packages/params/packs/*.json assets/packs/`).
- [ ] `round()` des expressions : arrondi « demi vers le haut » après normalisation à 15 chiffres significatifs
      (`round(1.005*1000)/1000 == 1.005`) — l'implémentation TypeScript doit faire de même.
- [ ] Test d'accessibilité `androidTapTargetGuideline` du formulaire journal (360×640, ×1,3).
- [ ] Sur appareil : autorisation notifications (Android 13+), notification planifiée visible, alerte critique
      plein écran, synchronisation après mode avion, base chiffrée (fichier illisible sans clé).

### Couverture des tests (DoD >= 80 % des lignes)

Mesure de reference sous Linux, dans l'image des goldens (une seule execution a la fois sur la machine partagee) :

```
# a la racine du depot
docker run --rm -v "$PWD:/w" -v rf-pub-cache:/root/.pub-cache -w /w/apps/mobile   ghcr.io/cirruslabs/flutter:3.38.3 sh tool/coverage.sh          # tous les tests
```

`tool/coverage.sh` lance `flutter test --coverage` puis calcule le pourcentage de lignes de `coverage/lcov.info`, par
dossier (`lib/core`, `lib/features/<module>`) et au total. `flutter test --coverage` n'inscrit que les fichiers charges
par au moins un test : les fichiers de `lib/` absents du rapport sont listes en fin de sortie et comptes a 0 %. Seules les
tables de textes `i18n/strings_*.dart` (constantes, aucune ligne executable) sont exclues. La mesure est en **lignes** : lcov Flutter ne fournit pas de donnees de branches, donc le critere « 100 % des branches des moteurs »
(`lib/core/params`) se verifie a part (vecteurs partages + revue des branches). Voir `docs/plan/requests.md`
pour ce qui n'est pas testable sans changement de code (`LocalDb.open`, `main.dart`).

## 9. Build release, signature, taille et mesures (lot P0.1)

### Signature release (aucune clé dans le dépôt)

`android/app/build.gradle.kts` lit la clé, par ordre de priorité :

1. variables d'environnement (CI) : `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
   `ANDROID_KEY_PASSWORD` (par défaut = mot de passe du keystore) ;
2. `android/key.properties` (ignoré par git, comme `*.jks` / `*.keystore`) :
   ```properties
   storeFile=C:/secrets/recallfarm-upload.jks   # relatif à android/ ou absolu, HORS dépôt
   storePassword=...
   keyAlias=upload
   keyPassword=...
   ```

**Sans keystore complet, toute tâche release échoue** (`RecallFarm : release refusee, ...`) : un APK release
signé avec la clé de debug ne pourrait pas être mis à jour par la vraie release, et la désinstallation
forcée détruirait les saisies non synchronisées. Les builds debug (et `flutter test`, `integration_test`)
ne sont jamais bloqués. Pour un essai local uniquement : `RECALLFARM_ALLOW_DEBUG_SIGNED_RELEASE=true`
(signature debug + `WARNING: ... APK d'essai, a ne jamais distribuer`).

Générer la clé d'upload (une fois), **hors du dépôt** (ex. `~/secrets/`, puis coffre de l'équipe) :

```bash
mkdir -p ~/secrets && cd ~/secrets
keytool -genkeypair -v -keystore recallfarm-upload.jks -storetype PKCS12 \
  -keyalg RSA -keysize 2048 -validity 10000 -alias upload \
  -dname "CN=RecallFarm, O=RecallFarm, C=CM"
base64 -w0 recallfarm-upload.jks > recallfarm-upload.jks.b64   # valeur du secret ANDROID_KEYSTORE_BASE64
```

`*.jks`, `*.keystore`, `key.properties`, `*.b64` et `*.jks.b64` sont ignorés par git dans `android/`, par
sécurité seulement : ne jamais créer ces fichiers dans le dépôt.

Secrets CI attendus (GitHub, environnement `release`) : `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. La CI décode le keystore dans `$RUNNER_TEMP` et exporte
`ANDROID_KEYSTORE_PATH` (étapes demandées dans docs/plan/requests.md, R-01).

Vérifier : `apksigner verify --print-certs build/app/outputs/flutter-apk/app-arm64-v8a-release.apk`.

### Taille (ENF-PER-04 : APK < 25 Mo)

```bash
flutter build apk --release --split-per-abi --target-platform android-arm,android-arm64
```

Un APK par ABI ; l'APK universel n'est plus l'artefact de référence. Leviers (ADR-008) : polices embarquées
au lieu de `google_fonts` (libapp.so arm64 16,1 → 8,5 Mo) et bibliothèques natives compressées.

À mesurer sur téléphone réel (D-10) : avec `useLegacyPackaging` les `.so` sont extraits à l'installation,
la **taille installée** (téléchargement + bibliothèques extraites) peut dépasser celle sans compression ;
comparer `adb shell dumpsys package app.recallfarm.recallfarm` / Paramètres > Stockage avec et sans,
sur un appareil 2 Go à stockage réduit.

| APK release (2026-11-10, Flutter 3.38.3) | Avant | Après |
|---|---|---|
| arm64-v8a | 33,95 Mo (33 950 458 o) | 12,61 Mo (12 613 359 o) |
| armeabi-v7a | 30,03 Mo (30 026 586 o) | 11,87 Mo (11 869 135 o) |
| x86_64 (émulateur) | 36,85 Mo (36 851 838 o) | 13,03 Mo (13 028 891 o) |

### Tests d'intégration (émulateur)

| Fichier | Contenu |
|---|---|
| `integration_test/smoke_test.dart` | E01 → E02 → compte hors ligne → E03, sans réseau |
| `integration_test/pilot_journey_test.dart` | MVP-SCOPE §6 par l'interface : OTP (dev_code) → consentements → exploitation → lot (E12) → saisie du jour (E13) → synchro → rappels (moteur local + serveur, écran Santé) |
| `integration_test/offline_sync_test.dart` | 50 cycles « mode avion » (saisies hors ligne, relance de l'app hors ligne tous les 10 cycles, coupure **après** envoi tous les 5 cycles), puis serveur = téléphone ; synchro chronométrée de 500 changements |
| `integration_test/db_key_migration_test.dart` | migration de la clé SQLCipher (phrase de passe → clé brute) ; app tuée **entre le rekey et l'écriture du marqueur** (pas pendant le rekey : cas couvert par l'atomicité de SQLCipher, non testé) ; rekey en échec (disque plein simulé) deux lancements de suite → app ouverte sur l'ancienne clé, données lisibles, marqueur absent, puis migration |
| `integration_test/startup_probe_test.dart` | coût d'ouverture de la base chiffrée sur l'appareil |

```bash
# API : recette (données fictives, OTP renvoyé en dev_code) ou pile locale vue de l'émulateur
flutter test integration_test/pilot_journey_test.dart -d emulator-5554 --dart-define=API_BASE_URL=https://recallfarm.com/v1
flutter test integration_test/offline_sync_test.dart -d emulator-5554 --dart-define=API_BASE_URL=https://recallfarm.com/v1 \
  --dart-define=CYCLES=50 --dart-define=BULK=500
```

Si Gradle ne joint pas `dl.google.com` (cas du 2026-11-10 sur le poste de dev), construire l'APK de test hors
ligne puis le lancer avec `flutter drive` :

```bash
flutter build apk --debug --config-only
(cd android && ./gradlew assembleDebug --offline -Ptarget=integration_test/pilot_journey_test.dart \
   -Ptarget-platform=android-x64 -Pdart-defines=<API_BASE_URL=... encodé en base64>)
flutter drive --driver=integration_test/driver/integration_test_driver.dart \
  --target=integration_test/pilot_journey_test.dart \
  --use-application-binary=build/app/outputs/flutter-apk/app-debug.apk -d emulator-5554 \
  --dart-define=API_BASE_URL=https://recallfarm.com/v1
```

Démarrage à froid : `integration_test/scripts/measure_cold_start.sh <apk> [runs]` (`am start -W` ;
FlutterActivity retarde le premier dessin Android jusqu'à la première frame Flutter, qui est depuis le
2026-12-10 l'écran de chargement : TotalTime ne mesure plus l'arrivée sur l'application). Par étape :
`ADB=... integration_test/scripts/measure_startup.sh <apk debug|profile> [runs] [serial]` lit le journal
`[startup]` de `StartupTrace` (temps depuis l'entrée de `main()`, debug et profile seulement) et donne
`proc->first_frame` (écran de chargement) et `proc->ready` (application affichée) depuis le `Start proc`
d'ActivityManager. Test sur appareil : `integration_test/startup_bootstrap_test.dart` (bootstrap réel,
réouverture de la base avec la même clé, `StartupGate` jusqu'à E01). Si l'émulateur manque de place pour l'APK
debug (~97 Mo), le lancer en profile x86_64 :
`flutter build apk --profile --split-per-abi --target-platform android-x64 -t integration_test/<test>.dart`
puis `flutter drive --profile --driver=integration_test/driver/integration_test_driver.dart
--target=integration_test/<test>.dart --use-application-binary=build/app/outputs/flutter-apk/app-x86_64-profile.apk`.
2G simulée :
`adb emu network speed edge && adb emu network delay edge` (retour : `speed full`, `delay none`).

### Bench 2G déterministe (hôte, sans émulateur)

`test/core/bench/sync_2g_bench_test.dart` fait tourner le vrai `SyncEngine` (dio + gzip, `LocalDb` même SQL en
SQLite FFI) contre une vraie API à travers `integration_test/support/throttle_proxy.dart` : un lien radio unique
(débit par sens, latence par sens, une poignée de main TCP par connexion). Contrairement à
`adb emu network speed edge`, le résultat ne dépend ni de l'émulateur ni de la charge de l'hôte pour la part
réseau ; la part serveur est mesurée à part (`server_ms` : du dernier octet de requête livré à l'API au premier
octet de réponse). Sans `BENCH_API`, le test est ignoré (aucune API, aucune mesure).

```bash
# API + passerelle nginx (mêmes réglages gzip que infra/nginx/gateway.conf) sur 127.0.0.1:9781
flutter test test/core/bench/sync_2g_bench_test.dart --dart-define=BENCH_API=http://127.0.0.1:9781/v1   --dart-define=BENCH_PROFILE=edge --dart-define=BENCH_N=500 --dart-define=BENCH_RUNS=3   # edge | gprs | none
```

Profils : `edge` = 118,4 kbit/s montant, 236,8 kbit/s descendant (valeurs historiques de l'émulateur), RTT
400 ms ; `gprs` = 40/80 kbit/s, RTT 600 ms ; TLS **modélisé** pour les deux (+2 RTT et 4,6 Ko de poignée de
main par connexion) ; un profil inconnu est refusé. Le cycle mesuré est un rattrapage (`sync(manual: true)` :
push, actions, pull, clé publique, manifeste, `/me`).

**Les chiffres sont des bornes basses** : pas de vrai TLS, pas de réveil radio (RRC, 1 à 2 s), pas de perte de
paquets, et la part « client » tourne sur le CPU d'un PC (SQLite FFI sans SQLCipher). La part client doit être
mesurée sur un téléphone 2 Go (D-10). Sortie : une ligne `SYNC-2G-BENCH {...}` par passe (octets sur le fil,
requêtes, temps serveur, temps total) et `SYNC-2G-BENCH-SUMMARY`.

### Mesures (émulateur Pixel 7, Android 16 / API 36, x86_64, **2 Go de RAM**, API de recette)

Mesures du 2026-11-10, poste de dev Windows (émulateur x86_64 non accéléré au mieux, hôte chargé) :
à refaire sur un vrai téléphone 2 Go (D-10).

| Exigence | Cible | Mesure | Statut |
|---|---|---|---|
| Taille APK (ENF-PER-04) | < 25 Mo | 12,6 Mo (arm64), 11,9 Mo (armv7), signés ; 2026-12-10 (sans base tz) : 12,4 Mo (arm64), 11,9 Mo (armv7) | ✅ |
| Démarrage à froid jusqu'à E01 | < 3 s | médianes 3,2 à 3,9 s, min 2,1 à 2,4 s (`am start -W`, 2×6 lancements entrelacés avant/après) ; une série au calme : médiane 2,65 s | ❌ non démontré : bruit de l'hôte > écart entre versions |
| Ouverture base chiffrée | — | 276 ms (phrase de passe, PBKDF2) → 13 ms (clé brute) | ✅ gain mesuré |
| 50 cycles mode avion | 0 perte | 50/50 journaux, 50/50 dépenses au centime, 0 doublon ; 5 relances hors ligne, 10 coupures après envoi ; dernière modification hors ligne conservée | ✅ |
| 500 changements, réseau normal | — | 37,2 s → 10,8 s (dont ~8 s de traitement serveur des 3 push) | amélioré |
| 500 changements, 2G simulée (EDGE) | < 10 s | 2026-11-10 (émulateur, recette) : ~70 s. **2026-11-29, bench hôte déterministe** (`test/core/bench/sync_2g_bench_test.dart`, EDGE 118,4/236,8 kbit/s, RTT 400 ms, API locale + nginx gzip) : **part réseau 6,1 s → 4,35 s** (requêtes 5 → 4 ; montant 23,7 → 19,0 Ko ; descendant 54,5 → 25,6 Ko) ; total 41,6 s → 19,6 à 41,0 s, dont **temps serveur du push 15 à 37 s** (hôte chargé, Postgres sous Docker Desktop). GPRS (40/80 kbit/s, RTT 600 ms) : réseau ~14-17 s → 9,6 s | ❌ non atteinte : le serveur doit tenir ≤ 11 ms par changement (docs/plan/requests.md 2026-11-29) ; en GPRS 10 s est physiquement inatteignable (plancher réseau 9,4 s), cible à trancher : docs/plan/questions.md Q-SYNC-03 |
| 500 changements, 2G simulée, revue v11 (borne basse) | EDGE < 10 s, GPRS < 20 s (Q-SYNC-03) | 2026-11-30, TLS modélisé, cycle de rattrapage (push + pull + clé + manifeste + packs + `/me`, 10 requêtes) : **EDGE** file vidée 18,7 à 23,4 s, cycle 22,5 à 27,2 s, dont réseau 8,5 s (push 4,7 ; pull 0,5 ; paramètres et `/me` 3,2 dont packs 1,6) et serveur 14 à 18,7 s ; **GPRS** file vidée 23,5 à 27,2 s, cycle 30,3 à 33,9 s, dont réseau 16,9 s (push 10,2) | ❌ serveur hors budget sur cet hôte chargé ; mesure de la cible sur la file vidée proposée (Q-SYNC-03) |
| 500 changements, émulateur `speed edge` (API 36) | — | 14,6 s (avant) / 16,2 s (après), API locale ; **le débit n'est pas réellement limité** : `adb emu network status` annonce 473,6 kbit/s mais 28 Ko de pull passent en 157 ms ; le temps mesuré est presque entièrement celui du serveur | ne sert plus de mesure 2G (bench hôte ci-dessus) |
| Parcours pilote | vert 3 fois de suite | 3/3 verts (OTP → exploitation → lot → saisie → 5 rappels locaux + 5 serveur) | ✅ |

### Démarrage à froid par étape (2026-12-10, émulateur Pixel 7 API 36 x86_64, 2 Go, utilisateur non connecté)

`measure_startup.sh`, 4 à 6 lancements à froid par série, médianes (min-max). « proc » = journal `Start proc`.
Avant = main b1729b75 instrumenté de la même façon ; l'écran visible avant `first_frame` est le splash natif.

| Étape (ms depuis `main()`, profile) | Avant | Après |
|---|---|---|
| lectures du trousseau (clé, marqueur, 2 jetons) | 1 614-2 438 (clé) + 113-145 (marqueur) + ~150 (jetons) en série | 1 `readAll` 1 300-1 590, en parallèle de la 1re image |
| ouverture SQLCipher (clé brute) | 86-102 | 100-157 |
| session, droits, packs | 145-167 + 81-84 + 63-70 en série | ~80-100 ensemble |
| notifications (base tz complète), connectivité | 11-29, 6-14 en série | en parallèle, base tz supprimée |
| `sync.start` (sans réseau dans les deux cas) | 75-92 | 28-47 ; 1re synchro après l'affichage |
| `main` → 1re image Flutter | 2 364 (2 270-2 395) : l'app | 1 138 (1 043-1 209) : écran de chargement |
| `main` → application affichée | 2 364 | 1 782 (1 604-1 977) |

| Mesure depuis le démarrage du processus | Avant | Après |
|---|---|---|
| profile : 1re image Flutter | 3 608 (3 459-3 790) | 2 417 (2 289-2 598) |
| profile : application affichée | 3 608 (3 459-3 790) | 2 979 (2 849-3 366) |
| profile, sans le préchauffage du keystore : application affichée | — | 3 927 (3 314-4 761) |
| debug (JIT, assertions) : 1re image Flutter | 6 289 (6 268-6 530) | 4 382 (4 040-4 690) |
| debug : application affichée | 6 289 (6 268-6 530) | 6 069 (5 822-6 258) |
| release : `am start -W` TotalTime (avant : l'app ; après : 1re image) | 1 430 (1 286-1 530) | 800 (765-893) |
| release : « Fully drawn » (`reportFullyDrawn`) | — | 801-853, égal à TotalTime : l'app est prête avant le 1er dessin Android |

Le debug reste lent par nature (≈ 0,7 s de compilation JIT de la première image de l'application, 1,9 s avant) :
juger le démarrage sur un APK profile ou release. Sur l'émulateur, le premier dessin Flutter attend ≈ 1,1 s la
surface Android après l'entrée de `main()` ; le préchauffage des primitives Tink et du keystore pendant ce temps
retire ≈ 0,9 s au chemin critique (série « sans le préchauffage »). À refaire sur un vrai téléphone 2 Go (D-10).
