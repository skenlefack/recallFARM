# Modèle de menace : programme Parcours (D-17, P2.1 et P2.2)

Auteur : securite-conformite. Date : 2026-12-10. Statut : **avant le code**. Les agents d'implémentation appliquent les
exigences SEC-PARC-xx ; le relecteur et securite-conformite les vérifient à chaque lot. Décision : `docs/plan/decisions/D-17-parcours-elevage.md`.
ADR et contrat de l'architecte (branche `feat/P2-parcours-architecte`) : pas encore livrés au moment de la rédaction. Ce document ne fixe
pas la forme des objets ; il fixe ce que la forme doit garantir. Toute divergence avec l'ADR sera résolue par une révision de ce document.

Existant réutilisé et relu (main e090a170) : studio des packs (`apps/api/src/studio/studio.service.ts`, règles RG-PAR-03 à RG-PAR-05,
quatre yeux, `param_publications`), signature Ed25519 des packs (`apps/api/src/common/keys.service.ts` `signPack`, vérification
`apps/mobile/lib/core/params/signature.dart` et `params_repository.dart`), langage d'expressions fermé (`packages/params/EXPRESSIONS.md`,
`EXPR_MAX_SOURCE_LENGTH`), réglages de ferme fermés par défaut (ADR-015, `farm-settings-check.ts`), k-anonymat
(`organisations.service.ts` `K_ANONYMITY_MIN = 5`, RG-SUR-02), consentements (`partage_organisation`, `partage_veterinaire`),
`audit_log` en ajout seul.

## 1. Flux nouveaux

| Flux | Description |
|---|---|
| F1 | Création, dérivation et édition d'un parcours dans le studio (console web) par un rôle de plateforme ou l'administrateur d'une Structure |
| F2 | Cycle de vie `brouillon → en_revision → valide → publie → archive`, retour arrière, retrait |
| F3 | Attribution et retrait du rôle expert (vétérinaire, zootechnicien) |
| F4 | Distribution du parcours publié (manifeste, téléchargement signé) et lecture par les moteurs TS et Dart |
| F5 | Choix d'un parcours à l'ouverture d'un lot ou d'un cycle, ajustement de paramètres par la ferme, y compris hors ligne puis synchro |
| F6 | Mesure de l'apport : situation de départ de la ferme, écarts par lot et par ferme, agrégats pour les Structures |
| F7 | Import de brouillons rédigés par IA à partir de sources publiques, marqués « à valider » |
| F8 | Tâches générées par le parcours et suivies par statut (à venir, en cours, réalisée dans les délais, réalisée hors délais, non réalisée), avec jour prévu, fenêtre de tolérance, criticité et mesures à la réalisation (complément du PO du 2026-12-10) |
| F9 | Paramètres globaux du suivi (seuils du rapport, règles de rappel et d'escalade, canaux) par niveau global, pays, org (P-11) |
| F10 | Actions de la ferme sur le suivi, mobile et web, hors ligne : date de démarrage, fenêtres, tâches personnelles, report ou annulation avec motif, désactivation d'un rappel ; réversibles (P-11) |
| F11 | Structure : vue des ajustements de ses membres, verrouillage de paramètres pour ses membres, envoi de rappels et d'escalades (SMS, WhatsApp, voix) (P-11) |
| F12 | Console : duplication d'un parcours, versions, diff (P-11) |

## 2. Ce qu'on protège

- **Santé animale et santé publique** : un protocole sanitaire faux publié (délai d'attente raccourci, antimicrobien critique en
  prévention, rappel de rage retiré, dose erronée) se propage à toutes les fermes qui suivent le parcours, **y compris hors ligne**,
  pendant des semaines. C'est l'actif principal : une erreur ici est plus grave qu'une fuite.
- **Intégrité de la chaîne de validation** : prouver, pour chaque version publiée, qui l'a écrite, quel expert l'a validée, quel contenu
  exact il a validé.
- **Isolation des Structures** : une coopérative ou un cabinet ne lit ni ne modifie le travail d'une autre, ni un parcours global.
- **Données de ferme** (mortalité, production, marge) : données économiques personnelles d'éleveurs identifiables (loi n° 2024/017,
  intitulé exact à confirmer ; Convention de Malabo). Elles ne sortent de la ferme qu'agrégées (k ≥ 5) et avec consentement.

## 3. Hypothèses d'attaquant

- **A1** : administrateur de Structure malveillant ou négligent. Il veut publier vite un parcours « maison » sans expert, ou lire les
  parcours et résultats d'une Structure concurrente.
- **A2** : auteur de plateforme (`param_author`) qui veut faire passer son propre contenu sans contrôle (auto-validation, second compte).
- **A3** : compte `platform_admin` volé.
- **A4** : éleveur qui modifie l'application ou sa base locale (téléphone rooté) pour dépasser les bornes d'un ajustement.
- **A5** : réseau hostile ou serveur de cache entre le téléphone et l'API (portail captif, rejeu d'une ancienne version).
- **A6** : contenu hostile ou faux dans un brouillon : texte piégé (XSS dans le studio), URL `javascript:`, expression injectée, pack
  géant, valeur inventée par une IA présentée comme une source.
- **A7** : membre d'une Structure qui recoupe des agrégats pour isoler les résultats d'une ferme précise.

## 4. Constats sur l'existant réutilisé

Classement : critique, élevé, moyen, faible. **Élevé = intégration de Parcours bloquée tant que l'exigence liée n'est pas livrée.**
L'existant n'est pas bloqué par ce document : ces constats deviennent bloquants parce que Parcours étend les droits aux Structures et
publie des protocoles de traitement.

| ID | Classe | Constat | Exigence |
|---|---|---|---|
| C-01 | **Élevé** | `hasPlatformRole` (`common/auth.ts` l. 160) donne tous les rôles à `platform_admin`. Une approbation par un `platform_admin` est donc journalisée comme `referent_review` (`studio.service.ts` l. 511) et satisfait RG-PAR-05 : la « validation experte » n'est pas prouvée, elle est déduite d'un rôle d'administration. | SEC-PARC-07 |
| C-02 | **Élevé** | Pack `org` sans `review_required` : l'administrateur de la Structure publie seul son brouillon (l. 553 à 562). RG-PAR-05 ne couvre que les **protocoles de vaccination obligatoires** (l. 531 à 548) : un protocole de traitement, un antimicrobien ou un délai d'attente d'une Structure se publie sans aucun expert. | SEC-PARC-12 |
| C-03 | Moyen | `patch` (l. 256) et `submit` (l. 486) ne contrôlent le rôle que si l'appelant n'est pas l'auteur : un administrateur retiré de sa Structure (ou un `param_author` dont le rôle est retiré) garde l'édition de son brouillon. | SEC-PARC-05 |
| C-04 | Moyen | Le journal d'édition (`param_publications`, action `edit`) ne garde ni l'empreinte ni le diff ; le contenu du brouillon est écrasé à chaque `PATCH` ; le studio n'écrit rien dans `audit_log`. On sait **qui** a édité, pas **quoi**. Une approbation ne porte pas l'empreinte du contenu approuvé. | SEC-PARC-11, SEC-PARC-16 |
| C-05 | Moyen | Le contenu signé porte `pack`, `version`, `level` mais pas `scope_ref` (Structure). Le mobile vérifie la signature mais ne compare pas `pack` et `version` signés à l'entrée du manifeste : un contenu signé d'une autre version ou d'une autre Structure, servi sous un autre nom, s'installe. | SEC-PARC-18 |
| C-06 | Moyen | Les rôles de plateforme ne s'attribuent qu'en base (aucune route, aucune trace dans `audit_log`). Pour un rôle expert, l'attribution doit être prouvée. | SEC-PARC-07 |
| C-07 | Faible | La clé publique des packs est lue du serveur et mise en cache à la connexion (confiance au premier usage), non embarquée dans l'APK. Résidu accepté tant que TLS est vérifié ; à revoir avec la rotation de clé. | Résidu R-04 |

## 5. STRIDE

| Flux | Menace | Scénario | Parade (exigence) |
|---|---|---|---|
| F1 | Usurpation (S) | A1 agit sur une Structure dont il n'est pas administrateur en passant l'UUID d'une version | Rôle ET portée vérifiés à chaque route, réponse 404 uniforme (SEC-PARC-01, 02) |
| F1 | Falsification (T) | A1 modifie un parcours global, ou dérive un parcours en desserrant un délai d'attente ou un rappel de rage | Écriture limitée au niveau `org` de sa Structure ; dérivation = nouveau pack ; verrous de pays/global non desserrables (SEC-PARC-03, 04) |
| F1 | Falsification (T) | Texte piégé (`<img onerror>`), URL `javascript:`, expression arbitraire, clé `__proto__` | Texte brut partout, URL https seules, jamais lues par le serveur, langage d'expressions fermé, clés interdites (SEC-PARC-19) |
| F1 | Déni de service (D) | Parcours de 2 Mo avec 50 000 tâches qui bloque le studio et le téléphone d'entrée de gamme | Limites de taille et de nombre, débit limité (SEC-PARC-20, 21) |
| F2 | Élévation (E) | A2 valide son propre parcours, ou le fait valider après l'avoir modifié | Validateur hors des éditeurs ; approbation liée à l'empreinte ; contenu figé en base hors brouillon (SEC-PARC-10, 11, 13) |
| F2 | Élévation (E) | A1 publie un protocole de traitement sans expert ; A3 valide « en expert » | Aucun chemin de publication sans validation experte ; `platform_admin` n'hérite pas du rôle expert (SEC-PARC-07, 12) |
| F2 | Répudiation (R) | « Je n'ai pas validé cette version » ; « ce n'est pas le contenu que j'ai validé » | Journal complet avec diff et empreintes, attestation signée dans le pack (SEC-PARC-16, 18) |
| F2 | Falsification (T) | Retour arrière vers une version jamais validée, ou dont l'expert a été retiré pour fraude | Retour arrière contrôlé (SEC-PARC-14) |
| F3 | Usurpation (S) | Faux vétérinaire, attestation inventée, auto-attribution | Attribution par une personne distincte, justificatif référencé, expiration, journal (SEC-PARC-07, 08) |
| F4 | Falsification (T) | A5 sert une ancienne version, la version d'une autre Structure, ou un contenu modifié | Signature Ed25519 existante, contenu signé lié au code, à la version, à la Structure et à l'attestation ; vérification mobile (SEC-PARC-18) |
| F4 | Divulgation (I) | Une ferme reçoit le parcours d'une Structure dont elle n'est pas membre | Manifeste filtré par adhésion active (SEC-PARC-06) |
| F5 | Falsification (T) | A4 pose un poids cible ou un prix hors bornes, ou touche un paramètre figé, hors ligne | Bornes du pack appliquées par le moteur Dart, le moteur TS et la route ; le moteur ignore une valeur hors bornes même déjà en base locale (SEC-PARC-26 à 29) |
| F5 | Répudiation (R) | « Je n'ai pas changé la date de vente » | Journal d'ajustement synchronisé, en ajout seul (SEC-PARC-29) |
| F6 | Divulgation (I) | A7 lit la marge d'une ferme précise par une cellule < 5 ou par différence de deux requêtes | k ≥ 5 sur les fermes consentantes, périodes et filtres fixes, aucune ligne par ferme (SEC-PARC-31, 32) |
| F6 | Divulgation (I) | A7 compare deux instantanés nocturnes successifs et retrouve, par soustraction des sommes absolues (total, par statut, critiques manquées, graves, ajustés), les tâches d'une seule ferme (ré-identification prouvée à la revue de DI-PARC-02) ; ou un propriétaire de plusieurs fermes « fait » à lui seul les 5 | Aucune somme absolue dans une vue de Structure ; taux arrondis au pas de 500 bp et médianes robustes (moyenne des 3 valeurs centrales), chacun avec ≥ 5 contributeurs ; k compté sur des **propriétaires** distincts ; les 3 classes d'observance toujours présentes, masquées au besoin ; refus de mesure exclu (SEC-PARC-31 bis) |
| F6 | Divulgation (I) | Partage sans consentement, ou après retrait | Consentement lu à chaque calcul (SEC-PARC-32) |
| F7 | Falsification (T) | Valeur inventée par l'IA publiée comme une recommandation sourcée | Marquage serveur non effaçable par l'auteur, publication refusée tant qu'un marqueur reste, source obligatoire des valeurs sanitaires (SEC-PARC-22 à 25) |
| F7 | Divulgation (I) | Données de ferme envoyées à un fournisseur d'IA | Aucune donnée de ferme dans la rédaction IA (SEC-PARC-25) |
| F8 | Falsification (T) | Une Structure ou une ferme passe un vaccin de « critique » à « normale », ou élargit sa fenêtre de tolérance, pour qu'il ne soit plus rappelé ni compté en retard | Criticité et fenêtres des tâches sanitaires = contenu sanitaire, validation experte, non desserrables en dessous du pays (SEC-PARC-36) |
| F8, F10 | Falsification (T) | La ferme recule la date de démarrage ou élargit une fenêtre après coup pour que des tâches en retard deviennent « dans les délais » (mesure de l'apport faussée) | Statut figé à la réalisation, aucun reclassement rétroactif, horodatage serveur, bornes de la date de démarrage (SEC-PARC-39) |
| F10 | Élévation (E) | A4 annule une tâche critique ou désactive le rappel de rage hors ligne | Actions interdites sur une tâche critique, refusées par le moteur Dart et par le serveur (SEC-PARC-38) |
| F11 | Déni de service (D) et coût | Une Structure configure des escalades qui envoient des dizaines de SMS par jour à chaque membre : coût, spam, désabonnement de la plateforme chez l'opérateur | Quotas par Structure et par ferme, plafond par tâche, heures calmes, consentement par canal, gabarits sans lien, coût imputé (SEC-PARC-42) |
| F11 | Élévation (E) | La ferme contourne un verrou de sa Structure (hors ligne, ou par le web, ou en quittant puis rejoignant) | Verrou dans le pack `org` signé, appliqué par les deux moteurs et le serveur à la réception (SEC-PARC-41) |
| F11 | Divulgation (I) | La Structure lit les tâches personnelles, les motifs d'annulation ou les ajustements d'une ferme non consentante | Vue agrégée k ≥ 5, ou par ferme sous consentement seulement, jamais les textes libres (SEC-PARC-43) |
| F12 | Élévation (E) | Dupliquer un parcours validé pour hériter de sa validation puis le modifier ; dupliquer un brouillon IA pour effacer ses marqueurs ; dupliquer le brouillon d'une autre Structure | La copie est un brouillon sans attestation, marqueurs conservés, source limitée à ce que l'appelant peut lire (SEC-PARC-44) |

## 6. Exigences

Agents : **moteurs** = moteurs-parametrage (`packages/params`, `apps/api/src/{params,studio}`, `apps/mobile/lib/core/params`) ;
**backend** = backend-elevage (lots, cycles, ajustements, santé) ou backend-economie-reseau (organisations, agrégats), précisé ;
**web** = web-frontend ; **mobile** = mobile-socle (vérification, base locale) ou mobile-ecrans (écrans), précisé.
Priorité : **B** = bloquant avant la publication du premier parcours (même en préproduction) ; **P** = avant le pilote.

### 6.1 Autorisation et portée (P-6)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-01 | Matrice rôle × portée écrite dans l'ADR, refus par défaut. Actions : lire, créer, dériver, éditer, soumettre, valider, publier, archiver, retour arrière, simuler. Acteurs : `param_author`, `param_publisher`, expert de plateforme, `platform_admin`, administrateur de Structure, expert de Structure, vétérinaire ou agent membre, éleveur. | e2e piloté par table : chaque route × chaque acteur, statut attendu (200/403/404/422) ; une cellule absente de la table fait échouer le test | moteurs | B |
| SEC-PARC-02 | Isolation entre Structures : aucune route (lecture, `PATCH`, soumission, revue, validation, publication, archive, retour arrière, diff, simulation, test) n'agit sur un parcours d'une autre Structure, brouillon ou publié. Réponse **404** identique à une version inexistante (pas d'énumération). | e2e IDOR : deux Structures A et B, l'administrateur de A rejoue chaque route avec les UUID de B ; 404 et aucune ligne écrite (journal compris) | moteurs | B |
| SEC-PARC-03 | Une Structure n'écrit qu'au niveau `org` de sa propre Structure. Dériver = créer un nouveau pack `org` qui porte `derived_from` (code, version, empreinte du parent) ; le parent n'est jamais modifié. | e2e : administrateur de Structure, `PATCH` d'un brouillon global → 403 ; dérivation → empreinte du parent inchangée, `derived_from` présent dans le contenu signé | moteurs | B |
| SEC-PARC-04 | La dérivation ou la surcharge `org` ne desserre aucun verrou sanitaire posé par `pays` ou `global` (délai d'attente plus court, rappel obligatoire retiré ou espacé, rage). Même règle dans les deux moteurs. | Vecteurs `packages/params/vectors` (résolution) : surcharge `org` d'un délai d'attente plus court → rejet `verrouillee` en TS et en Dart ; studio → erreur de validation non forçable | moteurs | B |
| SEC-PARC-05 | Rôle et portée revérifiés à chaque action, y compris pour l'auteur (corrige C-03) : un auteur qui a perdu son rôle ou son adhésion ne modifie ni ne soumet plus son brouillon. | e2e : auteur administrateur de Structure, adhésion passée à `inactif` puis `PATCH` → 403 | moteurs | B |
| SEC-PARC-06 | Une ferme ne reçoit (manifeste, téléchargement, liste de choix) que les parcours publiés globaux, de son pays, et ceux des Structures dont elle est membre active. | e2e manifeste : ferme membre de B seulement, aucun parcours de A ; téléchargement direct de la version de A → 404 | moteurs | B |

### 6.2 Rôle expert (P-5)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-07 | Rôle expert explicite, individuel, **jamais hérité de `platform_admin`** (corrige C-01, C-06). Attribution par une route dédiée, réservée à `platform_admin`, avec : qualité (vétérinaire, zootechnicien), pays, référence du justificatif (n° d'inscription à l'Ordre, diplôme), personne qui l'a vérifié, date d'expiration. L'attributeur n'est pas le bénéficiaire. Attribution, prolongation et retrait écrits dans `audit_log`. Le rôle détenu **au moment de la validation** est journalisé (comme `referent_review`). | Unitaire : `platform_admin` sans attestation → validation refusée (403) ; attestation expirée → 403 ; auto-attribution → 403. e2e : ligne d'audit à l'attribution et au retrait ; retrait après validation : la validation passée reste valable et prouvée | moteurs (studio), backend-economie-reseau si la route vit dans `organisations` | B |
| SEC-PARC-08 | Portée de l'expert : un expert de plateforme valide tout parcours ; un expert rattaché à une Structure ne valide que les parcours de cette Structure. | e2e : expert de A valide une version de B → 404 ; expert de A sur un parcours global → 403 | moteurs | B |

### 6.3 Cycle de vie (P-4)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-09 | Les transitions sont celles de D-17 et rien d'autre, appliquées par le serveur seul (le client n'envoie jamais un statut). | Unitaire : matrice 5 × 5 des transitions, chaque transition non prévue → 422 avec l'ID de règle | moteurs | B |
| SEC-PARC-10 | Séparation des tâches : le validateur n'est ni l'auteur ni un éditeur de la version (règle actuelle des éditeurs reprise). Pour une version importée sans auteur (sources, IA), l'opérateur de l'import compte comme éditeur. | e2e : auteur expert qui valide sa version → 422 RG-PAR-04 ; éditeur d'une seule ligne → 422 ; importeur → 422 | moteurs | B |
| SEC-PARC-11 | La validation porte l'empreinte SHA-256 du contenu validé ; la publication vérifie que l'empreinte du contenu publié est la même. Toute modification après validation annule la validation (retour en `brouillon`). | e2e : valider, modifier (par un chemin quelconque, y compris SQL direct en test), publier → 422 ; empreinte de l'approbation = `content_hash` publié | moteurs | B |
| SEC-PARC-12 | **Aucun chemin de publication d'un parcours sans validation experte**, à tout niveau, sans forçage possible (corrige C-02 pour les parcours : pas de dispense `review_required = false`). | e2e : administrateur de Structure publie son brouillon → 422 ; `param_publisher` publie une version `en_revision` approuvée par un non-expert → 422 ; `force_entities` ne lève pas cette erreur | moteurs | B |
| SEC-PARC-13 | Versions immuables hors brouillon, garanties **en base** : un trigger refuse toute mise à jour du contenu, de l'empreinte, de la signature et de l'attestation d'une version non `brouillon`, même pour `rf_app`. Archiver ne supprime rien ; une ferme qui suit une version archivée la garde lisible et vérifiable. | e2e migration : `UPDATE` du contenu d'une version publiée par `rf_app` → erreur ; up, down, up ; manifeste d'une ferme qui suit une version archivée → version servie, signature valide | moteurs | B |
| SEC-PARC-14 | Retour arrière : seulement vers une version déjà publiée, signée et validée par un expert dont l'attestation était valide à la date de validation ; rôle `param_publisher` (ou administrateur de Structure pour son niveau), motif obligatoire, journalisé. Un lot en cours n'est jamais basculé en silence (règle de l'architecte, Q-PARC-SEC-06). | e2e : retour vers une version jamais publiée → 422 ; vers une version invalidée (Q-PARC-SEC-03) → 422 ; motif vide → 400 | moteurs | B |
| SEC-PARC-15 | Retrait d'urgence sanitaire : un expert ou un `param_publisher` suspend une version publiée (motif obligatoire) ; le manifeste la marque suspendue ; le téléphone l'affiche à la synchro suivante et n'en génère plus de nouvelles tâches sanitaires. | e2e + test Dart : version suspendue → drapeau dans le manifeste, moteur Dart ne crée plus de tâche sanitaire, bandeau affiché | moteurs, mobile-ecrans | P |

### 6.4 Journal d'audit

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-16 | Chaque action de F1, F2, F3 et F5 écrit une ligne dans `audit_log` (ajout seul, trigger existant) : acteur, rôle détenu à cet instant, Structure (portée), version, action, horodatage UTC, empreinte avant et après, diff RFC 6902 borné (64 Kio ; au-delà, empreintes seules et contenu complet retrouvable par la version). Corrige C-04. | e2e : scénario créer → éditer ×2 → soumettre → valider → publier → archiver → retour arrière ; lignes attendues exactes, diff rejouable du contenu initial au contenu publié ; `UPDATE`/`DELETE` d'`audit_log` par `rf_app` → erreur | moteurs | B |
| SEC-PARC-17 | Conservation : `audit_log` 5 ans (purge existante) ; versions publiées et leurs attestations conservées tant qu'une ferme les suit, puis 5 ans (preuve sanitaire). Le contenu d'un parcours ne contient aucune donnée personnelle hors attestation (Q-PARC-SEC-08). | Unitaire studio : une valeur de type téléphone ou e-mail dans un texte du parcours → avertissement ; registre `users/data-registry.ts` à jour | moteurs, backend-economie-reseau (registre) | P |

### 6.5 Intégrité du contenu (P-1, P-5)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-18 | Réutiliser `KeysService.signPack` (Ed25519 sur le SHA-256 du JSON canonique). Le contenu signé contient : `pack`, `version`, `level`, `scope_ref`, `derived_from`, et un bloc d'attestation (validateur, qualité, date, empreinte du contenu validé). Le mobile refuse un pack dont la signature échoue, dont `pack`/`version`/`scope_ref` signés diffèrent de l'entrée du manifeste ou de la ferme, ou dont l'attestation manque pour un parcours. Corrige C-05. | Tests Dart (mobile-socle) avec vecteurs signés : délai d'attente modifié → rejet ; pack de A servi sous le code de B → rejet ; ancienne version servie sous le numéro de la nouvelle → rejet ; attestation retirée → rejet ; pack intact → installé. Test TS miroir sur la vérification serveur | moteurs (contenu signé), mobile-socle (vérification) | B |
| SEC-PARC-19 | Aucune expression injectable : les seules expressions sont celles d'EXPRESSIONS.md (fonctions connues, 1 000 unités au plus, aucun `eval`, aucune regex fournie par l'auteur, aucun gabarit exécutable). Textes rendus en texte brut (web : jamais `dangerouslySetInnerHTML` ; Flutter : `Text`, pas de rendu HTML). URL de sources : `https:` seule, affichée avec son domaine, jamais lue par le serveur (pas de SSRF). Clés `__proto__`, `constructor`, `prototype` refusées (`forbidden-keys`). | Studio : `when: "process.exit()"` et fonction inconnue → erreur ; URL `javascript:` ou `http:` → erreur. Web : libellé `<img src=x onerror=alert(1)>` rendu inerte (test de composant). Mobile : même libellé affiché littéralement (test de widget) | moteurs, web, mobile-ecrans | B |
| SEC-PARC-20 | Limites (valeurs par défaut, Q-PARC-SEC-10) : contenu canonique ≤ 256 Kio par parcours ; phases ≤ 60 ; tâches ≤ 1 000 ; étapes de protocole ≤ 200 ; durée ≤ 3 650 j ; texte ≤ 2 000 caractères ; sources ≤ 500 ; profondeur JSON ≤ 8 ; nombres finis, entiers là où un entier est attendu ; montants en entier d'unité mineure avec devise ISO 4217 lue du pack pays (jamais en dur). Mêmes limites au chargement Dart. | Tests aux bornes n et n + 1 côté studio (TS) et chargement (Dart) ; montant flottant → erreur | moteurs | B |
| SEC-PARC-21 | Débit limité : routes de studio des parcours sous les gardes existantes (`StudioRunThrottlerGuard`, `StudioTestThrottlerGuard`) ; création, dérivation et édition limitées par utilisateur et par Structure ; ajustements par ferme ; agrégats par Structure. | e2e : dépassement → 429 avec `Retry-After` | moteurs, backend | P |
| SEC-PARC-22 | Valeurs sanitaires (dose, voie, intervalle, délais d'attente viande, lait, œufs, molécule) : source citée obligatoire ; antimicrobiens classés critiques par la liste du pack pays (jamais par le code) refusés en usage préventif de routine ; protocole de rage du pack pays obligatoire et verrouillé dans tout parcours canin. | Studio : valeur sanitaire sans source → erreur ; antimicrobien critique en prévention → erreur ; parcours canin qui retire ou espace le rappel de rage → erreur ; vecteurs communs TS et Dart | moteurs | B |

### 6.6 Contenu rédigé par IA (P-5)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-23 | Tout élément produit par IA porte `provenance` (`origine: ia`, outil, date, `a_valider: true`), posé **par le serveur** à l'import (jamais déclaré par le client). Un `PATCH` qui retire ou modifie ce marqueur est refusé ; seule l'action de validation d'un expert l'efface, élément par élément ou par liste explicite, journalisée. | e2e : import → marqueurs présents ; `PATCH` par l'auteur qui retire `a_valider` → 422 ; validation experte → marqueurs effacés, ligne d'audit par élément | moteurs | B |
| SEC-PARC-24 | Interdiction technique : publication refusée tant qu'un marqueur `a_valider` reste, à tout niveau, sans forçage. Le mobile refuse aussi un pack qui en contient (défense en profondeur). Le studio affiche « Rédigé par IA, à valider » sur chaque élément marqué et dans la liste. | e2e : publication avec un marqueur → 422 ; Dart : pack signé contenant un marqueur → rejet ; web : badge visible et annoncé aux lecteurs d'écran | moteurs, mobile-socle, web | B |
| SEC-PARC-25 | Aucune donnée de ferme ni donnée personnelle dans la rédaction IA ; pas d'appel à un fournisseur d'IA depuis la plateforme sans ADR et modèle de menace dédiés (Q-PARC-SEC-11). | Revue : aucune dépendance ni sortie réseau IA (`egress-guard`, `dependency-floors`) | moteurs, relecteur | B |

### 6.7 Ajustements par la ferme (P-3)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-26 | Le parcours déclare chaque paramètre ajustable (type, min, max, pas, unité ou devise). Non déclaré = figé (ADR-015 étendu). Les paramètres sanitaires ne peuvent pas être déclarés ajustables (Q-PARC-SEC-07). | Studio : paramètre sanitaire déclaré ajustable → erreur ; vecteurs : paramètre non déclaré → rejet `verrouillee` | moteurs | B |
| SEC-PARC-27 | Le serveur rejette (422, motif) tout ajustement hors bornes ou non déclaré, en REST et en synchro, avec les bornes **de la version suivie par le lot**, pas de la dernière publiée. | e2e : poids cible max + 1 → 422 ; ajustement valable pour la v2 mais pas pour la v1 suivie → 422 ; synchro d'un ajustement falsifié → rejeté, valeur du serveur renvoyée | backend-elevage | B |
| SEC-PARC-28 | Le moteur Dart applique les mêmes bornes (mêmes vecteurs que TS) : l'écran n'enregistre pas une valeur hors bornes hors ligne, et le moteur **ignore** (valeur par défaut du parcours) une valeur hors bornes déjà présente en base locale. | Vecteurs `packages/params/vectors` communs ; test Dart : base locale modifiée à la main → calcul avec la valeur par défaut ; test de widget : saisie hors bornes refusée avec message | moteurs, mobile-ecrans | B |
| SEC-PARC-29 | Chaque ajustement est une entrée en ajout seul : ferme, lot, paramètre, ancienne et nouvelle valeur, acteur, appareil, horodatage client et serveur, empreinte de la version. Synchronisée, visible par la ferme. | e2e synchro : ajustement hors ligne puis synchro → entrée journalisée ; `UPDATE` de l'entrée → refus | backend-elevage, mobile-socle | B |

### 6.8 Mesure de l'apport (P-8)

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-30 | Minimisation : situation de départ limitée aux champs listés par l'ADR (mortalité, production, marge habituelle en unité mineure et devise, période), facultative, sans texte libre, finalité affichée à la saisie. Conservée tant que la ferme existe, effacée avec elle (purge existante) ; inscrite au registre des traitements. | e2e purge : situation de départ effacée avec la ferme ; registre à jour ; test de widget : finalité affichée | backend-elevage, mobile-ecrans, backend-economie-reseau (registre) | P |
| SEC-PARC-31 ter | (2e contre-revue de sécurité de DI-PARC-02, 2026-12-10 ; contrat `x-impact.org_counts`, `org_sensitive_min`, `org_frozen_periods`, `org_classes`.) Vues d'apport et d'exécution de Structure réservées à l'**admin de Structure** (vétérinaire retiré : il voyait les comptes de classe et le motif de masquage d'une nuit à l'autre). Comptes de contributeurs d'une classe publiés **arrondis au multiple de 5 inférieur** (jamais < 5). `critical_missed_bp` et `grave_bp` publiés seulement à partir de **20 propriétaires**. Périodes closes **figées** : une ferme qui entre n'est jamais ajoutée au passé ; un retrait de consentement ou un refus de mesure masque toute la période close concernée. Suppression complémentaire **itérative** sur l'union des propriétaires distincts de chaque nœud. | Test de contrat (x-roles, `multipleOf: 5`, seuil 20) ; e2e : vétérinaire → 403 ; entrée d'une ferme → période close inchangée ; retrait → période close entièrement masquée ; 6 puis 7 propriétaires → 5 publié les deux nuits | backend-economie-reseau, donnees-indicateurs | B |
| SEC-PARC-31 bis | (Revue de sécurité de DI-PARC-02, 2026-12-10 ; contrat `x-impact.org_k`, `org_no_sums`, `org_rate`, `org_median`, `org_classes`.) Aucune vue de Structure ne rend de somme ou de compte absolu (total, by_status, critical_missed, grave, adjusted, nombre de lots, tâches, sujets) ; `ExecutionReport` n'est servi qu'à la ferme. Seuls : des taux en points de base arrondis au pas de 500 et des médianes robustes (moyenne des 3 valeurs centrales, une valeur par propriétaire), chacun avec son nombre de contributeurs ≥ 5. k compté sur des **propriétaires** distincts (une personne à 3 fermes compte 1). Les 3 classes d'observance sont toujours rendues, masquées au besoin. Une ferme dont le propriétaire a refusé la mesure (`me-analytics-opt-out`) est exclue de tout agrégat. | Test de contrat (aucune clé de somme, `multipleOf: 500`, classes requises) ; e2e : deux nuits qui diffèrent d'une ferme → aucune valeur de cette ferme déductible ; 5 fermes d'un même propriétaire → masqué ; refus de mesure → ferme absente | backend-economie-reseau, donnees-indicateurs | B |
| SEC-PARC-31 | Agrégats pour une Structure : seulement sur ≥ 5 fermes distinctes **consentantes** (`K_ANONYMITY_MIN`), cellules sous le seuil masquées, aucune ligne par ferme ou par lot, périodes et filtres fixes (pas de filtre libre qui réduirait un groupe), suppression complémentaire quand un total permettrait de déduire une cellule masquée. | e2e : 4 fermes → masqué ; 5 fermes dont une sans consentement → masqué ; deux requêtes qui diffèrent d'une ferme → aucune cellule déductible | backend-economie-reseau | B |
| SEC-PARC-32 | Consentement lu à chaque calcul (jamais en cache au-delà de la requête) ; un retrait vaut au calcul suivant ; aucun export brut vers une Structure ; un vétérinaire ne voit les résultats d'une ferme que sous `partage_veterinaire` de cette ferme. | e2e : retrait du consentement puis appel → ferme exclue ; vétérinaire sans consentement → 404 | backend-economie-reseau | B |
| SEC-PARC-33 | Mesure par la plateforme elle-même : agrégats anonymes, refus de mesure (`me-analytics-opt-out`) respecté ; politique de confidentialité mise à jour (finalité, catégories) avant la mise en service, relue par le juriste. | e2e : compte avec refus exclu des agrégats ; point ajouté à `docs/legal/README.md` | backend-economie-reseau, securite-conformite | P |
| SEC-PARC-34 | Écrans de Structure : aucun nom de ferme ni valeur individuelle sous le seuil ; mention « moins de 5 fermes » à la place. | Test de composant web : cellule masquée affiche la mention, aucun nom dans le DOM | web | P |

### 6.9 Tâches, suivi et ajustements étendus (complément du PO et P-11)

Principe : tout ce que P-11 rend modifiable l'est **dans des bornes déclarées par un pack signé**, avec le même contrôle à trois
endroits (moteur Dart hors ligne, moteur TS, route du serveur qui fait foi), journalisé et réversible. Le web de l'éleveur passe par
les mêmes routes que le mobile ; il n'a aucun chemin propre.

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-36 | La criticité d'une tâche, sa fenêtre de tolérance et son jour prévu sont du contenu du parcours. Pour une tâche sanitaire (vaccin, traitement, délai d'attente, biosécurité) : modification soumise à validation experte (SEC-PARC-12) ; un niveau `org` ne peut ni abaisser la criticité ni élargir la fenêtre au-delà de ce que fixe le pays ; une fenêtre cite sa source ou porte « estimation » (marqueur `a_valider` si estimation non validée). | Vecteurs de résolution : `org` passe un vaccin obligatoire de `critique` à `normale` → rejet ; élargit sa fenêtre → rejet ; studio : fenêtre sanitaire sans source ni « estimation » → erreur | moteurs | B |
| SEC-PARC-37 | Paramètres globaux du suivi (seuils du rapport, règles de rappel et d'escalade, canaux) : objets de pack versionnés aux niveaux global, pays, org, mêmes droits (SEC-PARC-01 à 05), même cycle et même journal ; un niveau `org` ne retire pas un rappel d'une tâche critique et ne le rend pas plus rare que le pays. | e2e : administrateur de Structure modifie un paramètre de suivi global → 403 ; vecteurs : `org` qui supprime le rappel J-1 d'un vaccin critique → rejet | moteurs | B |
| SEC-PARC-38 | Actions de la ferme (date de démarrage, fenêtres, tâche personnelle, report, annulation, désactivation d'un rappel) acceptées seulement si le parcours les ouvre, dans ses bornes. Sur une tâche **critique** : ni annulation, ni désactivation de rappel, report seulement dans la fenêtre de tolérance ; une tâche critique non faite reste « non réalisée ». Motif obligatoire (liste fermée + texte court facultatif ≤ 280 caractères) pour report et annulation. Mêmes règles en Dart et en TS (vecteurs communs) et à la route (REST et synchro). | Vecteurs : annulation d'une tâche critique → rejet TS et Dart ; e2e synchro d'une annulation falsifiée → rejetée, état du serveur renvoyé ; test de widget : bouton « Annuler » absent sur une tâche critique | moteurs, backend-elevage, mobile-ecrans, web | B |
| SEC-PARC-39 | Intégrité du suivi : le statut d'une tâche est **calculé** (jamais saisi) à partir des fenêtres en vigueur à son échéance ; une fois réalisée ou close, son statut est figé : un ajustement postérieur (date de démarrage, fenêtre) ne le reclasse pas. Date de démarrage bornée (Q-PARC-SEC-16) ; réalisation datée par l'horodatage client **et** de réception serveur, écart journalisé ; une date de réalisation dans le futur ou avant le démarrage du lot est refusée. Les mesures à la réalisation (poids moyen, morts, aliment) sont typées et bornées par le parcours. | Vecteurs : réalisée hors délais, puis date de démarrage reculée → statut inchangé ; e2e : date de réalisation future → 422 ; mortalité > effectif → 422 | moteurs, backend-elevage | B |
| SEC-PARC-40 | Réversibilité : chaque action de la ferme a son inverse (rétablir, réactiver, revenir aux valeurs du parcours), enregistrée comme une nouvelle entrée ; rien n'est supprimé (journal SEC-PARC-29). Tâches personnelles : texte brut ≤ 280 caractères, ≤ 200 par lot, rappels par l'application seulement sauf canal payé par la ferme (Q-PARC-SEC-14), jamais vues par une Structure. | e2e : désactiver puis réactiver un rappel → deux entrées, état final identique à l'initial ; tâche personnelle 201 → 422 | backend-elevage, mobile-ecrans | B |
| SEC-PARC-41 | Verrou de Structure : posé dans le pack `org` (politique `verrouillee` existante), donc signé et lu par les deux moteurs ; valeur verrouillée comprise dans les bornes du parcours parent ; ne vaut que pour les fermes membres actives ; le serveur juge à la **réception** (un ajustement fait hors ligne avant le verrou et reçu après est refusé, avec message à l'éleveur, Q-PARC-SEC-13) ; quitter la Structure lève le verrou à la résolution suivante, rejoindre le réapplique. Ni le web ni la synchro ne le contournent. | Vecteurs : ferme membre, surcharge d'un paramètre verrouillé par l'org → rejet TS et Dart ; e2e : ajustement hors ligne horodaté avant le verrou, reçu après → 422 ; verrou hors bornes du parent → erreur de studio | moteurs, backend-elevage, mobile-socle | B |
| SEC-PARC-42 | Rappels et escalades configurés par une Structure : quota journalier et mensuel par Structure et par canal (SMS, WhatsApp, voix), plafond par ferme et par jour, plafond de relances par tâche, heures calmes dans le fuseau du pays, consentement de canal de la ferme (`messages_sms`, `messages_whatsapp`) et désinscription respectés, coût imputé au budget de la Structure (refus au-delà, jamais à la charge de la plateforme en silence) ; texte par gabarit validé, sans URL ni numéro de téléphone libres (hameçonnage) ; escalade seulement vers des membres de la Structure consentants. Dépassement journalisé et signalé à l'administrateur de la Structure. | e2e : règle qui produirait 50 SMS par ferme et par jour → plafonnée, ligne d'audit ; ferme sans `messages_sms` → aucun SMS ; gabarit avec `http` → erreur ; quota de Structure épuisé → envoi refusé, notification | backend-economie-reseau, moteurs (validation des règles) | B |
| SEC-PARC-43 | Vue des ajustements des membres par la Structure : agrégée (k ≥ 5) par défaut ; par ferme seulement sous `partage_organisation` en vigueur (et, pour un agent, dans son `farmer_scope`) ; jamais les textes libres (motifs, tâches personnelles). | e2e : ferme sans consentement absente de la vue par ferme ; agent hors de sa portée → 404 ; aucun texte libre dans la réponse | backend-economie-reseau, web | B |
| SEC-PARC-44 | Duplication : source limitée à ce que l'appelant peut lire (jamais un brouillon d'une autre Structure) ; la copie est un **brouillon** du niveau de l'appelant, sans attestation ni validation héritée, marqueurs `a_valider` et `provenance` conservés, `derived_from` renseigné, journalisée. Le diff entre versions n'expose que des versions lisibles par l'appelant. | e2e : dupliquer une version publiée validée → brouillon sans attestation, publication → 422 tant qu'aucun expert n'a validé ; dupliquer un brouillon IA → marqueurs présents ; dupliquer un brouillon de B depuis A → 404 | moteurs | B |

### 6.10 Transversal

| ID | Exigence | Test attendu | Agent | Prio |
|---|---|---|---|---|
| SEC-PARC-35 | Contrat : chaque route nouvelle déclare 401, 403, 404, 422, 429 ; validation stricte des entrées (`whitelist`, `forbidNonWhitelisted`) ; aucune dépendance nouvelle sans ADR ; `npm audit` et osv sans vulnérabilité haute ; aucun secret dans le dépôt. | Test de contrat ; `npm audit --omit=dev` ; `osv-scanner` ; recherche de secrets sur la branche | tous | B |

## 7. Résidus acceptés (faible)

- **R-01** : deux comptes tenus par la même personne (auteur et expert) contournent la séparation des tâches. Atténué par l'attribution
  nominative de l'expert avec justificatif (SEC-PARC-07) et le journal ; non détectable techniquement.
- **R-02** : un expert attesté peut valider une erreur de bonne foi. Parade : source citée par valeur, journal, retrait d'urgence (SEC-PARC-15).
- **R-03** : un téléphone qui ne synchronise plus garde une version suspendue jusqu'à sa prochaine synchro.
- **R-04** : clé publique en confiance au premier usage (C-07).
- **R-05** : la signature prouve que la plateforme a publié et que l'attestation existe ; elle ne prouve pas cryptographiquement la
  signature personnelle de l'expert (pas de clé par expert en v1, Q-PARC-SEC-03).
- **R-06** (accepté, 2e contre-revue de DI-PARC-02, 2026-12-10) : « n−1 avec 4 complices ». Avec k = 5 et sans bruit ajouté, un admin de
  Structure qui connaît les valeurs de 4 des 5 propriétaires d'une cellule publiée (4 complices, ou 4 fermes qu'il tient lui-même)
  déduit celle du 5e : une médiane robuste et un taux arrondi bornent la précision mais ne l'empêchent pas. Atténué par les comptes
  arrondis au multiple de 5, le seuil de 20 pour les parts sensibles, les périodes closes figées, la suppression complémentaire
  itérative et la vue réservée à l'admin ; non supprimé sans bruit différentiel (hors v1). À revoir si une Structure a moins de
  10 membres actifs ou si le pilote montre des cellules de 5 à 9 propriétaires fréquentes.

## 8. Questions ouvertes

| ID | Question | Réponse par défaut proposée |
|---|---|---|
| Q-PARC-SEC-01 | Les statuts de D-17 (`en_revision`, `valide`, `archive`) ne sont pas ceux du studio (`en_revue`, `teste`, `retire`). Nouveaux statuts ou correspondance ? (architecte) | Correspondance possible si `valide` exige l'attestation experte (SEC-PARC-12) ; les exigences portent sur le sens, pas sur le nom. |
| Q-PARC-SEC-02 | Nouveau rôle `expert_parcours` ou réutiliser `referent_sanitaire` ? | Réutiliser `referent_sanitaire` pour RG-PAR-05 et créer l'attestation d'expert (qualité, justificatif, expiration) commune aux deux ; aucun des deux hérité de `platform_admin`. |
| Q-PARC-SEC-03 | Quels justificatifs prouvent la qualité d'expert (n° d'inscription à l'Ordre national des vétérinaires, diplôme de zootechnicien) ? Qui vérifie ? Durée ? Que devient une validation si l'attestation se révèle frauduleuse ? (PO) | Vérification par un `platform_admin` autre que le bénéficiaire ; seule la référence du justificatif est gardée, pas la pièce ; validité 2 ans ; fraude → versions validées par cet expert suspendues (SEC-PARC-15) et refusées au retour arrière. |
| Q-PARC-SEC-04 | Les Structures ont-elles leurs propres experts en v1, ou tout passe-t-il par les experts de plateforme ? (PO) | Oui : un vétérinaire d'un cabinet peut être attesté expert pour sa Structure seulement (SEC-PARC-08), attestation délivrée par la plateforme. |
| Q-PARC-SEC-05 | Le validateur peut-il aussi publier ? | Oui s'il n'est pas éditeur : les quatre yeux sont tenus entre l'auteur et le validateur. |
| Q-PARC-SEC-06 | Lot en cours à la publication d'une nouvelle version ou à une suspension (architecte, D-17). | Le lot reste épinglé à sa version (empreinte) ; on lui propose la nouvelle, jamais de bascule silencieuse ; en cas de suspension sanitaire, alerte et proposition de bascule. |
| Q-PARC-SEC-07 | Faut-il permettre des ajustements sanitaires « plus prudents » seulement (allonger un délai d'attente) ? | Non en v1 : aucun paramètre sanitaire ajustable par la ferme. |
| Q-PARC-SEC-08 | Le nom du validateur est-il distribué aux fermes dans le pack signé (donnée personnelle) ? (PO, DPO) | Oui : nom et qualité (« Validé par Dr X, vétérinaire »), accepté par l'expert à l'attribution ; le n° du justificatif n'est pas distribué. |
| Q-PARC-SEC-09 | La mesure de l'apport partagée avec une Structure relève-t-elle de `partage_organisation` ou d'une nouvelle portée de consentement (marges = données économiques) ? (PO, juriste) | `partage_organisation` existant, texte du consentement et politique de confidentialité complétés (marges agrégées) avant mise en service. |
| Q-PARC-SEC-10 | Valeurs des limites de taille (SEC-PARC-20). (architecte) | Celles de SEC-PARC-20, à ajuster sur le plus gros parcours réel (bovin) mesuré. |
| Q-PARC-SEC-11 | La rédaction IA se fait-elle hors plateforme (import de brouillons) ou par un service intégré ? (PO) | Hors plateforme en v1 : import de brouillons marqués, aucun appel IA depuis l'API. |
| Q-PARC-SEC-12 | Une ressource d'une autre Structure répond 404 (recommandé) alors que le studio actuel répond 403. On aligne le studio existant ? (architecte) | 404 pour les parcours ; alignement du studio existant dans le même lot. |
| Q-PARC-SEC-13 | Verrou posé par une Structure pendant qu'une ferme ajuste hors ligne : on juge à la réception (refus) ou à l'horodatage client (falsifiable) ? (architecte, PO) | À la réception ; l'éleveur voit « Votre coopérative a fixé ce réglage » et la valeur verrouillée s'applique. |
| Q-PARC-SEC-14 | Qui paie les SMS, WhatsApp et appels déclenchés par les règles d'une Structure ou par les tâches personnelles d'une ferme, et quels quotas par défaut ? (PO) | Structure : son budget, quotas par défaut 2 SMS par ferme et par jour, 3 relances par tâche, heures calmes 20 h à 7 h. Tâches personnelles : application seulement en v1. |
| Q-PARC-SEC-15 | Quelles tâches sont « critiques » au sens de SEC-PARC-38 : celles marquées ainsi dans le parcours, ou aussi toute tâche liée à un protocole obligatoire du pays ? (PO, experts) | Les deux : marquage du parcours, et toute tâche d'un protocole `mandatory` du pays est critique d'office. |
| Q-PARC-SEC-16 | Bornes de la date de démarrage d'un lot modifiable par la ferme. (PO) | 30 jours dans le passé, 90 dans le futur ; modifiable tant qu'aucune tâche n'est réalisée, ensuite seulement par un nouveau lot. |

## 9. Traçabilité D-17 → exigences

| D-17 | Exigences |
|---|---|
| P-1 (objet de pack, moteurs TS et Dart) | SEC-PARC-04, 18 à 20, 28 |
| P-3 (ajustement par la ferme) | SEC-PARC-26 à 29 |
| P-4 (statuts, versions immuables) | SEC-PARC-09 à 16 |
| P-5 (sources, IA, validation experte) | SEC-PARC-07, 08, 12, 22 à 25 |
| P-6 (droits d'édition, portée, séparation) | SEC-PARC-01 à 06, 10 |
| P-8 (mesure de l'apport) | SEC-PARC-30 à 34, 39 |
| Complément du PO (tâches suivies par statut, fenêtre, criticité, mesures) | SEC-PARC-36, 38, 39 |
| P-11 (tout gérable : console, ferme, Structure) | SEC-PARC-37 à 44 |

Note sur le complément du PO : ce document ne décrit aucune tâche de parcours ; le jour prévu, la fenêtre, la criticité et les
mesures de chaque tâche relèvent des documents de contenu des filières (moteurs-parametrage). Il fixe seulement les règles de
sécurité qui s'appliquent à ces attributs (SEC-PARC-36, 38, 39).
