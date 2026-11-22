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
- `ensureSourcePacks` (demarrage API, seed) publie une version source seulement si `(code, version)`
  est absent ET si aucune version deja publiee du pack (servie ou retiree) n'est plus haute en semver :
  sinon log « source plus ancienne que la version publiee : ignoree ». Un deploiement ne defait donc ni
  une publication du studio (1.2.0) ni son retour arriere (1.2.0 -> 1.0.0, puis source 1.1.0 ignoree).
  Quand il publie, il retire les versions publiees du pack, comme une publication complete du studio.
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
  comparateurs restent tels quels : ils ne voient que des versions sur lesquelles ils concordent. Couvre aussi les bases ou deux
  versions de base sont restees publiees (demarrage anterieur a ce correctif). `ensureBundled` reste
  « inserer si absent » ; le mobile prend la semver la plus haute (revue v6, M3).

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
