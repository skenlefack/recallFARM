// ME-PARC-02 — LA règle d'explication du figement de la date de démarrage, en un seul endroit.
//
// Règle validée par le PO (Q-PARC-21) : la date reste modifiable (dans -30 / +90 jours) tant qu'AUCUNE tâche n'est
// réalisée ; la clôture d'une fenêtre ne la fige plus, les occurrences déjà closes gardent leur fenêtre. Le moteur
// reste l'autorité (refus `fige`) ; ici on sait seulement QUOI expliquer à la ferme.
import 'parcours_adjust_models.dart';

/// [hasRealisation] : au moins une entrée « fait » existe pour le lot (`first_realisation_at` non nul).
StartDateFreeze startDateFreeze({required bool hasRealisation}) =>
    hasRealisation ? StartDateFreeze.realisation : StartDateFreeze.none;
