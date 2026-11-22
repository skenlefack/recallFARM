# CHANGELOG des vecteurs communs (RG-PAR-02)

Un vecteur ne se modifie qu'avec l'accord de l'architecte (CLAUDE.md). Une ligne par modification,
la plus recente en haut. Les vecteurs sont lus a l'identique par l'API (TypeScript) et le mobile (Dart).

| Date | Vecteur (fichier / cas) | Modification | Raison | Accord |
|------|-------------------------|--------------|--------|--------|
| 2026-11-22 | `resolution.json` / « param_version reflète la pile » | attendu `...+pays.CM@1.0.0` -> `...+pays.CM@1.1.0` | Le bloc `phone` (Q-MOB-CTRY-01) arrive dans une nouvelle version mineure `pays.CM@1.1.0` ; `1.0.0` reste celle publiee (main 5bbf9c3), une version publiee est immuable (ADR-007, Q-PAR-PHONE-01). Le cas lit les packs de `packages/params/packs`, il suit donc la version du depot. | architecte, 2026-11-22 (branche `feat/P1-v4-pack-cm-1.1`) |
