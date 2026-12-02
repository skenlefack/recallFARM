# ADR-015 — Reglages de ferme fermes par defaut

Statut : ACCEPTE par l'architecte (2026-12-01, Q-PAR-WF-06) ; **ecart a ENGINES.md §1 CONFIRME par le PO
(2026-12-02)**, y compris ses effets : plus aucune ferme n'ajoute d'etape a un protocole servi, `recurring.route`
verrouille (Q-PAR-WF-08-PO). Ouvrir un reglage a la ferme = politique explicite dans un pack publie. Contrat : `apps/api/openapi.json` (`FarmSettingsView`, `FarmSettingsErrorView`),
test `apps/api/test/contracts-farm-settings.e2e-spec.ts`.

## Contexte
`PUT /v1/farms/{id}/settings` enregistre `farm_settings.overrides` (`"<kind>:<code>" -> objet partiel`), applique par
`resolvePacks` au niveau `ferme`, apres les packs. ENGINES.md §1 dit « `libre`, defaut si aucune politique » : tout ce
que le pack ne verrouille pas explicitement, une ferme peut le changer. Les revues ont montre que c'est un trou par
construction, pas un oubli ponctuel :
- **(f)** `{"recurring": null}` effacait le rappel de rage de `chien_cm` sans rejet (corrige : etape 5 bis) ;
- **B1** une ferme pouvait poser son propre `override` et se desserrer elle-meme (corrige : `override` refuse a la ferme) ;
- **M1** sur `chien_cm`, seuls `recurring.every_days` et `steps` etaient gouvernes : `{"reference":"x"}` supprime tous
  les rappels du protocole, `species` et `mandatory` sont libres, un champ d'etape existant (`offset_days`
  inclus) est modifiable ;
- **M2** `disease:*` sans politique (`notifiable` lu par les rappels et la validite reglementaire), `alert_rule` avec
  `when`/`source`/`severity`/`propose` libres, `kpi:statut_rage.expr` libre ; une cle inconnue est enregistree puis
  ignoree sans bruit.
Aucun ecran web ni mobile n'ecrit ces reglages aujourd'hui (route API seule) ; le mobile ne les applique pas.

## Options
1. **Verrous dans les packs seuls** (poser `verrouillee` partout ou il faut). Necessaire (Q-PAR-WF-06 point 1) mais
   insuffisant seul : chaque nouvelle propriete d'un pack nait ouverte a toutes les fermes ; l'oubli d'un auteur de pack
   redevient un trou de securite sanitaire.
2. **Ferme fermee par defaut** (retenu) : au seul niveau `ferme`, une propriete, une sous-cle (`params.<k>`,
   `<prop>.<k>`) ou un champ d'element existant n'est accepte que sous une politique **presente** et non `verrouillee`
   (chemin precis, puis forme nue, puis politique `libre` du parent) ; absente -> rejet `verrouillee`.
3. **Liste blanche par route** (la route connait les proprietes autorisees). Rejete : du specifique d'espece dans le
   code (interdit par CLAUDE.md), divergence avec le moteur Dart (RG-PAR-02), double source de verite.

## Decision
- Option 2 dans le moteur (TS et Dart, memes vecteurs `resolution.json`), niveau `ferme` uniquement. Les niveaux de
  pack (global -> org) gardent `libre` par defaut ; la semantique d'`ajout_seulement` ne change pas (un code nouveau reste
  ajoute a la ferme). Pas de notion « expression » dans le moteur.
- Option 1 en plus (packs `pays.CM` 1.3.0, `global.core` 1.1.0, `filiere.volaille` 1.2.0, `filiere.canin` 1.2.0) et
  studio qui refuse un objet de securite sans verrous minimaux (avant le pilote).
- A la route, **avant** `resolvePacks` (controles qui ne dependent pas des politiques) : `objet_inconnu`,
  `valeur_non_objet`, `expression` (cles `when`, `warn`, `expr`, `guard`, `visible_if`, `required_if` a toute
  profondeur, quelle que soit la politique ; liste exportee par `studio/pack-validation.ts`), `trop_volumineux`
  (> 32 768 octets). Un rejet suffit : 422 `RG-PAR-01`, rien n'est enregistre, chaque rejet est journalise.
- Ouvrir un reglage a la ferme = une politique explicite dans un pack publie (quatre yeux du studio), jamais du code.
  Ouvrir une expression a la ferme exigerait `checkExpr` + budget a la route et une nouvelle ADR.

- A la route, **apres** `resolvePacks` (Q-PAR-WF-08 n5, 2026-12-02) : `element_invalide`, element ajoute par la ferme et
  accepte par les politiques mais inutilisable par le moteur de rappels (ENGINES.md §2 regle 8, `protocolIssues` non
  vide) ; un rejet par probleme, `property` = `<liste>.<code>.<champ>`. Soit **5 raisons de route** (`objet_inconnu`,
  `valeur_non_objet`, `expression`, `trop_volumineux`, `element_invalide`) en plus des 3 du moteur ; meme controle au GET
  et dans l'audit (`farm-settings-check.ts`).
- **Element nouveau d'une liste `ajout_seulement` a la ferme** (Q-PAR-WF-08, 2026-12-01, revue v9-ferme-fermee B1) :
  soumis aux politiques de champ `<liste>.<champ>`, champ sans politique ou `verrouillee` refuse, element entier ou rien
  (ENGINES.md §1 « Element nouveau a la ferme ») ; defense du moteur de rappels (ENGINES.md §2 regle 8). Q-PAR-WF-09 :
  2 vecteurs Q-PAR-WF-04 ajustes.

## Consequences
- **Aucun ecran touche** ; aucun rappel ne change sur les telephones (packs embarques mis a jour seulement).
- **Reglages deja enregistres jamais reecrits** (aucune migration destructive) : une entree devenue interdite est rejetee
  a chaque resolution, donc inerte, et **visible** dans `GET /farms/{id}/settings` -> `rejected` (au plus 100, memes
  controles que le PUT). **Releve avant deploiement** par un script en lecture seule (`params:audit-farm-settings`,
  etape bloquante de DEPLOIEMENT.md §5) : 0 ligne attendue, sinon decision de l'orchestrateur.
- Le contrat de `rejected` ajoute 5 raisons de route aux 3 du moteur (4 a l'origine, `element_invalide` le 2026-12-02) ; `kind`, `code`, `property` deviennent nullables
  (une cle ou tout le corps refuse). Les clients ne doivent pas supposer une liste fermee a 3 raisons.
- Volumetrie (50 000 fermes, 1 M de rappels/an) : la plupart des fermes n'ont aucun reglage -> `rejected = []` sans
  resolution ; sinon une resolution sur la pile memoisee, bornee par les 32 Kio. Un changement de pack limite a
  `override` ne recalcule que les fermes dont `overrides` vise l'objet (pas tout le parc via ADR-007).
- Cout pour le PO : tout reglage de ferme souhaite doit etre liste et pose dans les packs. Si le PO refuse l'ecart,
  revenir a l'option 1 seule exige de repasser chaque objet de securite des packs servis (risque M1/M2 residuel).
