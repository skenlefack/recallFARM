# ADR-007 — Une version de pack publiee est immuable ; tout changement de contenu = nouvelle version

Statut : ACCEPTE (architecte, 2026-11-22, Q-PAR-PHONE-01)

## Contexte
Le commit 14476b9 a ajoute le bloc `phone` a `packages/params/packs/pays.CM.json` en gardant la
version `1.0.0`, parce que le vecteur `resolution.json` (« param_version reflète la pile ») figeait
`pays.CM@1.0.0`. Or l'installation des packs est indexee par `(code, version)` partout :
`ParamsService.ensureSourcePacks` (demarrage API et seed), `ParamsRepository.ensureBundled` (packs
embarques du mobile) et la tire du manifeste mobile (`hasPack(code, version)` -> rien n'est
retelecharge). Une base ou un telephone deja installe garde donc `pays.CM@1.0.0` sans bloc `phone`,
et depuis cef406d l'OTP d'un nouveau numero +237 y repond 422 (aucun pack ne porte l'indicatif).
Deux contenus differents portant la meme version auraient aussi deux empreintes/signatures : la
provenance `pack@version` (RG-PAR-01, `param_version` des sujets) ne designerait plus un contenu unique.

## Options
1. Garder 1.0.0 et faire mettre a jour par `ensureSourcePacks` une version dont le contenu differe.
   Ecarte : re-signe en silence une version deja servie, casse la provenance et l'audit, et ne
   corrige pas les telephones (la tire du manifeste saute une version connue ; il faudrait comparer
   les empreintes et remplacer localement, donc reecrire l'historique aussi cote client).
2. Publier `pays.CM@1.1.0` (= 1.0.0 + bloc `phone`), restaurer 1.0.0 a l'identique, adapter le
   vecteur avec une entree au CHANGELOG des vecteurs. Retenu.
3. Faire embarquer les packs de base dans le vecteur pour qu'il ne fige plus les versions du depot.
   Souhaitable a terme (vecteur stable quand un pack evolue) mais plus large : reporte.

## Decision
- Une version publiee (`param_pack_versions.status = 'publie'`, fichier de `packages/params/packs`
  deja livre) ne change jamais de contenu. Ajout de champ ou d'objet sans rupture : version mineure ;
  correction de texte : patch ; rupture : majeure (regles du studio inchangees).
- `packages/params/packs` porte la version COURANTE de chaque pack (un fichier par code) ; les
  versions anterieures vivent dans les bases (immuables) et l'historique git. `pays.CM` passe a
  `1.1.0` ; l'octet exact de `1.0.0` (5bbf9c3) est garde en fixture de test
  (`apps/api/test/fixtures/packs-published/pays.CM@1.0.0.json`).
- `ensureSourcePacks` (demarrage API, seed), pour une source dont `(code, version)` est absent :
  1. une version deja publiee du pack (servie ou retiree) est plus haute en semver : source ignoree (log) ;
     un deploiement ne defait pas un retour arriere du studio (1.2.0 -> 1.0.0, puis source 1.1.0) ;
  2. une version servie (complete ou en deploiement progressif) a ete publiee par le studio
     (`published_by` renseigne) : la source n'est PAS publiee, elle est inseree au statut `teste`
     (proposee au studio, publication a quatre yeux qui retire et recalcule) et un log `error` le signale ;
  3. sinon (versions servies toutes issues des sources) : publiee et signee ; les versions servies sont
     retirees, chaque retrait journalise dans `param_publications` (`retire`, « source … publiee au
     demarrage »). Revue v7 M-A.
- Recalcul des rappels apres une publication, de source au demarrage OU du studio (revues v8 M-2, v9 N-1) :
  meme fonction `protocolsToRecompute`, portee sur TOUTE la pile servie : protocole change / ajoute / retire
  -> ce protocole ; maladie changee dans n'importe quel pack (ex. `global.core`) -> les protocoles servis qui
  la planifient ; `reminder_plan` ou `plan` change -> tous les protocoles servis ; rien d'autre (aucun pour
  1.0.0 -> 1.1.0, bloc `phone` seul). Jamais pendant le demarrage : marqueur durable `recompute_pending`
  ecrit dans la transaction de publication (`ParamsService.scheduleRecompute`), execute en tache de fond
  (apres `listen`, ou apres la publication studio) par `runPendingRecomputes`. Issue : `recompute_done`
  seulement si tous les sujets ont reussi ; sinon `recompute_partial` (sujets en echec) et le marqueur reste
  ouvert ; marqueur illisible -> `recompute_failed`, les suivants continuent. Plusieurs instances : chaque
  job est reclame (`recompute_claimed`) sous `pg_try_advisory_xact_lock` avec un bail de 30 min, sans
  garder de connexion pendant le recalcul ; un bail expire (instance tombee) est repris. Index
  `reminders_protocol_open_idx` et `param_publications_version_action_idx` (migration reversible
  `RecomputeIndexes1761500000010`). Protocole retire / ajoute, rappels manuels : Q-PAR-RECOMP-01 (PO).
  Le retour arriere du studio planifie le meme recalcul (revue v10 M-1). La portee est l'union sur TOUTES
  les versions servies du pack, deploiements progressifs compris (v10 m-4) ; l'impact affiche par le diff
  du studio est cette meme portee (v10 m-8). Un travail `recompute_partial` est repris au plus
  `RECOMPUTE_MAX_RETRIES` fois (3), puis clos `recompute_failed` (log error) (v10 m-6).
- Dette acceptee (revue v10 m-1, m-2, m-3, m-5) : la file de recalcul est sure pour un deploiement a UNE
  instance (cas du pilote). A plusieurs instances : un travail cree pendant la reclamation d'un autre peut
  attendre le passage suivant (verrou en `try`), un travail solde peut etre rejoue (pas de revalidation a la
  reclamation), le bail de 30 min n'est pas renouvele (recalcul > 30 min repris en double), le cache de pile
  d'une autre instance peut avoir 30 s de retard. A traiter avant toute mise a l'echelle horizontale
  (Q-PAR-RECOMP-02). Premiere installation d'un pack sur une base existante : aucun recalcul (v10 m-9), un
  nouveau pack de filiere ou d'organisation qui redefinit une maladie ou un plan ne s'applique aux rappels
  ouverts qu'au prochain acte du sujet.
- Une source proposee en `teste` n'a pas d'auteur : sa publication exige une approbation par une autre
  personne que le publieur (quatre yeux, RG-PAR-04). Elle ne se publie pas telle quelle : ses changements
  se reportent dans un brouillon issu de la version servie (runbook `docs/DEPLOIEMENT.md` §5).
- Version servie (API `pickVersions`) : la plus haute en semver hors deploiement progressif, et non
  plus la derniere par `published_at`. Ordre unique cote API : `compareSemver` de
  `apps/api/src/params/engine/semver.ts` (re-exporte par `studio/draft-stack.ts`, pile du brouillon).
  Le mobile (`compareSemver` de `resolution.dart` : `selectPacks`, `latestCountryPack`) donne le meme
  ordre sur les versions `x.y.z` ; il differe sur les pre-versions et versions mal formees.
- Forme unique d'une version (Q-PAR-SEMVER-01) : MAJOR.MINOR.PATCH numerique strict, sans zero de tete ni
  suffixe (`PACK_VERSION` / `kPackVersion`, vecteur commun `packages/params/vectors/semver.json`), controlee
  partout ou une version entre : `ensureSourcePacks` (erreur explicite au demarrage, rien n'est installe),
  studio (creation de brouillon et retour arriere : 422 ; validation du contenu), mobile (pack embarque ou
  entree du manifeste ignores avec un log, comptes dans `rejected` pour le manifeste). Les deux
  comparateurs restent tels quels : ils ne voient que des versions sur lesquelles ils concordent.
- Studio (liste des packs, nombre d'objets, base du diff) : meme regle que `pickVersions` (semver la plus
  haute hors deploiement progressif), y compris quand deux versions de base sont restees publiees
  (demarrage anterieur a ce correctif). `ensureBundled` reste « inserer si absent » (revue v6 M3, v7 m-c).

## Consequences
- Recette et telephones installes recoivent le bloc `phone` au prochain demarrage / mise a jour de
  l'appli ou a la prochaine tire du manifeste (1.1.0 est une version inconnue, donc telechargee et
  sa signature verifiee). Prouve par `apps/api/test/params-upgrade.e2e-spec.ts` (avec les cas M3).
- Limite connue : un retour arriere du studio vers une version plus basse n'est pas suivi par un
  telephone qui a deja la plus haute (le mobile garde la semver la plus haute installee, le manifeste
  ne retire rien localement). A traiter cote mobile (retrait des versions absentes du manifeste).
- Tout changement d'un pack de base qui touche une version figee dans un vecteur exige l'accord de
  l'architecte et une ligne de `packages/params/vectors/CHANGELOG.md`.
- Une base neuve n'a que `pays.CM@1.1.0` : un retour arriere du studio vers 1.0.0 n'y est pas possible
  (sans objet en production, ou 1.0.0 est deja publiee).
- Exception documentee (revue v7 m-a) : le contenu de `pays.CM@1.1.0` a change sous la meme version sur les
  branches de developpement (729184a, puis 1e897b1 : forme du bloc `phone`). Cette version n'a jamais ete
  livree (ni `main` ni recette) : pas de nouvelle version. Toute base de dev/QA demarree sur `int/*` entre
  ces commits, et toute appli installee depuis ces branches, garde l'ancien 1.1.0 (deja installe, donc
  jamais remplace) : reinitialiser la base (`make seed` sur une base vide) et reinstaller l'appli.
- Avant un deploiement, lancer la requete du runbook (`docs/DEPLOIEMENT.md` §5) : un pack dont la version
  servie vient du studio recevra la source en `teste`, a publier ensuite au studio.
