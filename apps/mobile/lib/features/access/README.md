# features/access — essai, lecture seule, preavis, connexion par mot de passe (lot P1.4 mobfin)

Ecrans de mobile-ecrans. Aucune regle metier ici : la decision d'ecrire vient de la porte du socle
(`writeGateProvider`), l'essai de `TrialClient` (MS-07), l'accuse du preavis de `PurgeNoticeClient`, la connexion de
`PasswordAuthClient` (voir `lib/core/README.md`, « Services pour les ecrans, P1.4 mobfin »).

| Fichier | Role | Exigence |
|---|---|---|
| `access.dart` | `farmWriteCheckProvider`, `writeLockedProvider`, `farmDoneCheckProvider` ; `AccessBanner` (essai ou lecture seule), `TrialBanner`, `ReadOnlyBanner`, `WriteLockedHint` ; `guardWrite` (ecriture par `readOnlyEventsProvider.run`, message `read_only_blocked`) | ME-01, D-11 points 3, 4, 6 |
| `trial_start.dart` | `TrialStartAction` (« Demarrer mon essai gratuit », « Garder mes donnees : essai gratuit ») et `trialOfferStatus` (conditions de ME-03) | ME-03, EF-ABO-01 |
| `held_entries_panel.dart` | « Saisies en attente de paiement » (Reglages) | ME-02, MS-03, MS-06 |
| `purge_notice.dart` | `PurgeNoticeBanner` : preavis de suppression, source `purgeNoticeProvider` (MS-09, `PurgeNoticeView`), version COMPACTE sur l'Accueil (titre, « Pas avant le {date}. », « Garder mes donnees : essai gratuit » en un geste et « Exporter mes donnees » cote a cote : contrat `notice.app_message`, « C'est fait » reste visible sans defilement a 360x640 x1,3) ; l'icone « En savoir plus » ouvre la feuille de la maquette MobilePreavis (filet, corps, boutons empiles, Fermer ; le corps ne promet pas l'essai s'il n'est pas offert). L'accuse part une fois par passe quand la version compacte, celle qui informe, est effectivement affichee | ME-04, D-11 point 10 |
| `account_profile.dart` | champs `has_password`, `phone_verified`, `email_verified`, `email` de `GET /v1/me` (en ligne) en attendant `AppSession` | ME-03, MOB-MDP-01 |
| `account_security.dart` | textes des `AuthResult`, `PasswordField`, section Connexion des Reglages (creer / changer le mot de passe, ajouter l'adresse), « Mot de passe oublie » (page web) | MOB-MDP-01, D-13 |
| `access_strings.dart` | catalogue fr/en de ces ecrans (`context.trM`), parite testee par `test/widgets/access_strings_test.dart` | i18n |

Utilisation dans un ecran :

```dart
const AccessBanner(padding: EdgeInsets.only(bottom: 12));            // bandeau d'essai ou de lecture seule
final locked = ref.watch(writeLockedProvider);                       // bouton d'ecriture inactif
onPressed: locked ? null : _save,
final ok = await guardWrite(context, () => repo.saveSale({...}));   // refus -> message, rien d'ecrit
```

« Fait » sur un rappel reste permis en lecture seule (`farmDoneCheckProvider`, action `rappel_fait`).

Tests : `test/widgets/access_read_only_test.dart`, `trial_start_test.dart`, `purge_notice_test.dart`,
`password_screens_test.dart`, `access_strings_test.dart`, `mobfin_golden_test.dart`.

`signup` (EF-ANA-01, ME-05) : aucun point de succes mobile (pas d'ecran d'inscription par mot de passe, `/auth/otp/verify` n'indique pas la creation) ; `UsageEvents.signup` est pret, la demande reste ouverte dans docs/plan/requests.md. `login {method: otp}` part apres `session.signedIn` (account_screen.dart).
