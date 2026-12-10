# Changelog — écrans parcours (mobile)

## ME-PARC-01
- M00 à M07, M11, M12 : choix, démarrage, plan, réalisation, report et annulation, états vides et messages.
- Revue : ancre `cible` (M02 demande la date visée, jour 0 donné par le dépôt) ; actions permises lues du dépôt
  (`canComplete`, `canPostpone`, `canCancel`) ; lecture seule d'une tâche non ouvrable ; codes de refus du moteur avec un
  texte par raison et par écran ; plage de report fournie par le dépôt ; nom du lot lu du dépôt ; « bande » remplacé
  par « lot » ; envois protégés contre le double appui ; liste du plan paresseuse ; menu de report depuis le plan.
- Changements d'interface du dépôt (pour ME-PARC-02 et le socle) : `preview` et `start` prennent `startDate?` et
  `targetDate?` ; `postpone` et `cancel` prennent `note?` ; `PlanTask` exige `canComplete`, `canPostpone`,
  `canCancel` ; `ParcoursOption.currencyMinorUnit` est obligatoire ; `postponeDates(from, to)` remplace la version à fenêtre.
