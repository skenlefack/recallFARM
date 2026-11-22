# CHANGELOG des vecteurs communs (RG-PAR-02)

Un vecteur ne se modifie qu'avec l'accord de l'architecte (CLAUDE.md). Une ligne par modification,
la plus recente en haut. Les vecteurs sont lus a l'identique par l'API (TypeScript) et le mobile (Dart).

| Date | Vecteur (fichier / cas) | Modification | Raison | Accord |
|------|-------------------------|--------------|--------|--------|
| 2026-11-22 | `phone.json` (nouveau fichier) | **Ajout** (aucun vecteur existant modifie) : validation du bloc `phone` des packs pays (`blocks`) et normalisation d'une saisie en E.164 (`normalise`) | Revue v6 M1/m1/m2 et Q-PAR-PHONE-02 : le motif regex `national_pattern` (ReDoS) est remplace par une forme sans regex `national_numbers: [{ prefixes, length }]` ; une seule table de cas lue par TS et Dart. | orchestrateur, 2026-11-22 (consigne revue v6) — **a confirmer par l'architecte** |
| 2026-11-22 | `semver.json` (nouveau) | ajout : motif `^(0\|[1-9]\d*)\.(0\|[1-9]\d*)\.(0\|[1-9]\d*)$`, versions valides et invalides, ordre croissant attendu de `compareSemver` (dont `1.10.0` > `1.9.0`) | Q-PAR-SEMVER-01 : seules des versions MAJOR.MINOR.PATCH strictes entrent (sources API, studio, packs embarques et manifeste mobile), versions sur lesquelles les comparateurs TS et Dart concordent ; lu par `apps/api/src/params/engine/semver.spec.ts` et `apps/mobile/test/core/params/pack_version_test.dart` | orchestrateur (ajout approuve) et architecte, 2026-11-22 |
| 2026-11-22 | `resolution.json` / « param_version reflète la pile » | attendu `...+pays.CM@1.0.0` -> `...+pays.CM@1.1.0` | Le bloc `phone` (Q-MOB-CTRY-01) arrive dans une nouvelle version mineure `pays.CM@1.1.0` ; `1.0.0` reste celle publiee (main 5bbf9c3), une version publiee est immuable (ADR-007, Q-PAR-PHONE-01). Le cas lit les packs de `packages/params/packs`, il suit donc la version du depot. | architecte, 2026-11-22 (branche `feat/P1-v4-pack-cm-1.1`) |
