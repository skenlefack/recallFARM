# Parcours d'elevage du depot (brouillons, D-17 P-5, P-9)

Parcours convertis des documents de contenu `docs/parcours/contenu/*.md` (MP-PARC-07). **Ce sont des brouillons non
valides** : le document et chaque element portent `a_valider: true`, chaque valeur cite sa source (`sources`, et
`field_sources` pour les valeurs sanitaires) ; `estimation_redacteur` designe une estimation a confirmer.

| Fichier | Parcours | Sujet | Contenu |
|---|---|---|---|
| `volaille_chair_45j.json` | Poulet de chair en 45 jours (J-21 a J59, jalon de vente) | lot | volaille.md § 4 |
| `volaille_pondeuse_78s.json` | Poule pondeuse sur 78 semaines (jalon de reforme) | lot | volaille.md § 5 |
| `chien_chiot_12m.json` | Chiot de la naissance a 12 mois | chien | canin.md § 4.3 (chiots), § 5.3 |
| `chien_reproduction_portee.json` | Reproduction canine, jalons saillie et mise bas, parcours enfant du chiot | chien | canin.md § 4 |

Regles :
- Importes au demarrage de l'API **en brouillon** (`apps/api/src/studio/parcours/parcours-import.ts`) ; la provenance
  (`origin: source`, fichier, date) est posee par le serveur, jamais dans ces fichiers. Aucun n'est publie sans la
  validation d'un expert atteste (ADR-023, SEC-PARC-12, 24) ; ne retirer aucune marque `a_valider` a la main.
- Controles : `packages/params/tests/parcours-files.test.mjs` (schema, structure) et
  `apps/api/src/studio/parcours/repo-parcours.spec.ts` (validation studio dans les piles servies, budgets dores des contenus
  a 0,5 %). Choix de conversion et limites : `docs/plan/questions.md` (Q-PARC-MP07-01).
- Nouvelle version d'un parcours : nouveau numero (`version`), le serveur importe une version plus haute en nouveau brouillon.
