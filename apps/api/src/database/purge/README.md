# database/purge — `accounts:purge-decouverte` (DI-02)

Specification : `docs/contracts/purge-decouverte.criteria.json` 1.3.0 (`criteria.spec.ts` compare `PURGE_CRITERIA` au fichier). Vague 3 : **essai a blanc seulement**.

- `criteria.ts` : criteres du code (identifiants, motifs, ordre). `evaluate.ts` : SQL des exclusions (une colonne par critere), `activeDuringNotice`
  (seule implementation, lue par BE-14), `recheckAccount` (`users FOR UPDATE` + `pg_try_advisory_xact_lock(checkout:user:<id>)`, verrou occupe = `reporte`).
  `dry-run.ts` : rapport. `args.ts` : refus de `--execute`, `--restore`, `--notice` (vague 4).
- Lancer : `DATABASE_URL=... TRIAL_HASH_PEPPER=... TRIAL_GO_LIVE_AT=2026-12-15T08:00:00Z npm run accounts:purge-decouverte [-- --json]` (`:prod` dans l'image).
- Ne ecrit rien : ni passe, ni item, ni audit. Le rapport ne contient que des decomptes (aucun identifiant, numero, adresse ni nom).
- Refuse sans `TRIAL_HASH_PEPPER` (X-TRIAL ne peut pas etre verifie : jamais de sous-exclusion silencieuse).
- Execution reelle et retour : hors vague ; exigeront l'accord ecrit du PO et une sauvegarde de moins de 24 h.
