# tests/contract/rappels-email — contrat de D-14 (ADR-021)

Lancer : `node --test "tests/contract/rappels-email/*.test.mjs"` (Node >= 22, aucune dependance).

- Vecteurs `packages/params/vectors/reminders.json` groupe `delivery_plan` rejoues sur l'oracle `lib/delivery-oracle.mjs`
  (regle 6 revisee de `packages/params/ENGINES.md` §2), avec contre-epreuves (e-mail sans preuve d'adresse, ordre force).
- Le groupe `notification_plan` reste exact avec le plan actuel et le plan `pays.CM` 1.5.0 propose.
- Schemas `pack-objet-plan-rappels` et `pack-objet-gabarit-message` ; specification `docs/contracts/rappels-email.spec.json`.

L'oracle prouve la coherence des vecteurs avec la regle, pas que les moteurs TS et Dart la respectent (job `parity`, MP-EM-01).
