# D-16 — Identite visuelle de l'application mobile (logo, bleu clair)

Date : 2026-12-10. Decision du proprietaire du produit (PO).

## Decision
1. Le logo de l'application est le LogoMark du site (`apps/web/src/components/Logo.tsx`) : icone de
   lancement Android (PNG + icone adaptative vectorielle), libelle « RecallFarm », widget `RfLogoMark`
   (une seule definition Dart) dans les ecrans d'onboarding.
2. Le fond marine des maquettes `docs/design/Mobile*.dc.html` est remplace par un bleu net et lumineux
   (esprit Microsoft Fluent). L'ecart aux maquettes est voulu par le PO ; mises en page, rayons,
   espacements et textes des maquettes restent la reference.

## Raison
Le marine (#062B4F) est juge trop sombre. Le bleu de reference Fluent #0078D4 donne seulement 4,53:1
avec du blanc et 3,5:1 avec le lime : le fond d'ecran retenu est donc une teinte un peu plus profonde
(#0A64B0) qui reste franche et garde l'accessibilite AA ; #0078D4 est conserve pour les boutons/pastilles
« brand » (texte blanc, 4,53:1).

## Palette retenue (`apps/mobile/lib/core/theme/tokens.dart`)
| Jeton | Hex | | Jeton | Hex |
|---|---|---|---|---|
| bg | #0A64B0 | | text | #FFFFFF |
| navBg | #005A9E | | textMuted | #E3F1FC |
| panel | #085498 | | textSoft | #F0F8FE |
| panel2 | #064A87 | | chevron | #CFE5F8 |
| panelDeep | #003F73 | | lime / cyan | #C8F169 / #8FE3FF (inchanges) |
| brand | #0078D4 | | ink (texte sur lime/ambre/corail) | #05294D |
| line / lineSoft | #3F92D6 / #2A7FC6 | | errorText / cyanText | #FFD9CF / #BDEFFF |
| border / dashed | #8CC3EE / #A9D4F6 | | creamText / brandOutline | #0A3F73 / #106EBE |

Ambre, corail, panneaux ambre/alerte et fond creme sont inchanges.

## Contrastes (WCAG 2.x, calcules par script ; texte >= 4,5, gros texte et composants >= 3)
| Paire (avant-plan sur fond) | Ratio | Usage |
|---|---|---|
| text sur bg | 6.06 | texte |
| muted sur bg | 5.27 | texte |
| soft sur bg | 5.65 | texte |
| chev sur bg | 4.68 | texte |
| lime sur bg | 4.69 | texte |
| cyan sur bg | 4.22 | gros texte / icone / bordure |
| amber sur bg | 3.23 | gros texte / icone / bordure |
| coral sur bg | 2.41 | non utilise en texte |
| border sur bg | 3.22 | gros texte / icone / bordure |
| text sur panel | 7.69 | texte |
| muted sur panel | 6.68 | texte |
| soft sur panel | 7.16 | texte |
| lime sur panel | 5.95 | texte |
| cyan sur panel | 5.34 | texte |
| amber sur panel | 4.09 | gros texte / icone / bordure |
| coral sur panel | 3.05 | gros texte / icone / bordure |
| border sur panel | 4.08 | gros texte / icone / bordure |
| chev sur panel | 5.94 | texte |
| line sur bg | 1.82 | non utilise en texte |
| text sur panel2 | 8.99 | texte |
| muted sur panel2 | 7.81 | texte |
| lime sur panel2 | 6.95 | texte |
| text sur navBg | 7.10 | texte |
| muted sur navBg | 6.17 | texte |
| lime sur navBg | 5.49 | texte |
| chev sur navBg | 5.49 | texte |
| muted sur panelDeep | 9.32 | texte |
| text sur panelDeep | 10.72 | texte |
| cyan sur panelDeep | 7.45 | texte |
| ink sur lime | 11.35 | texte |
| ink sur amber | 7.81 | texte |
| ink sur coral | 5.83 | texte |
| white sur ink | 14.68 | texte |
| white sur brand | 4.53 | texte |
| text sur sire | 7.89 | texte |
| ink sur cyan | 10.20 | texte |
| creamText sur cream | 9.43 | texte |
| creamMuted sur cream | 6.12 | texte |
| white sur brandOutline | 5.26 | texte |
| brand sur cream | 4.01 | gros texte / icone / bordure |
| ink sur bg | 2.42 | non utilise en texte |

Notes : cyan (4,22) et amber (3,23) sur bg ne servent qu'en icones/filets ; le texte cyan sur bg
passe par `cyanText` (4,9) et l'ambre sur bg par `amberStrong`. Le corail sur bg (2,41) n'est jamais du
texte : les messages d'erreur utilisent `errorText` (4,64 sur bg, 5,89 sur panel) ; le corail reste sur
l'ecran d'alerte critique (fond alertBg, 7,51). `line` (1,82) est decoratif (separateurs) ; les contours de
champs utilisent `border` (3,22 sur bg, 4,08 sur panel). Le texte sur lime/ambre/corail utilise `ink`
(11,35 / 7,81 / 5,83), plus l'ancien `bg` qui n'est plus assez sombre.

## Portee et effets
- Ressources Android (icone, styles, couleurs) modifiees avec l'accord du PO bien qu'attribuees a mobile-socle.
- Les goldens (reference Linux) changent tous : a regenerer sous Linux par l'orchestrateur.

## En-tete global (2026-12-10)
Demande directe du PO : « un bon header sur toutes les pages, logo a gauche, utilisateur connecte a droite, avec les
icones notification et autres ». Ecart aux maquettes (qui n'ont pas d'en-tete commun) decide par le PO.

- Un seul widget, `RfTopBar` (`apps/mobile/lib/features/shell/top_bar.dart`), pose par `RfTopBarFrame` dans le
  `builder` de `MaterialApp.router` : il couvre les onglets (AppShell) ET les ecrans pousses hors coquille, sans
  toucher chaque ecran. Fond `navBg`, 56 dp + barre d'etat, cibles 48 dp.
- Gauche : bouton retour (seulement si la route peut revenir en arriere), `RfLogoMark`, « RecallFarm » (le texte est
  coupe sans debordement a 320 px). Droite : synchro (synchronise / N en attente / en cours / hors ligne / erreur ;
  appui = derniere synchro + « Synchroniser maintenant »), cloche (rappels du jour ou en retard + alertes ouvertes,
  lus dans `remindersProvider` et `alertsProvider` ; appui = ecran des rappels, ou des alertes s'il n'y a que des
  alertes), avatar (initiales du nom, sinon icone ; menu : nom + contact masque, « Mon compte et parametres »,
  « Formules », « Se deconnecter » = la deconnexion et la confirmation existantes de `SettingsScreen.logout`).
- Absent : onboarding (`/onboarding/*`, `/no-farm`), ecran de mise a jour, alerte critique plein ecran.
- `ScreenHeader` ne repete plus le bouton retour simple quand l'en-tete global le porte (fermer « X » et retours
  personnalises conserves) : un seul retour, le titre de la page reste sous l'en-tete. L'accueil garde
  « Bonjour {prenom} » et le nom de la ferme.
- La pastille texte `ConnectionBadge` des onglets est conservee (message explicite) en plus de l'icone nuage.
- Contrastes calcules sur `navBg` (#005A9E) : blanc 7,10 ; textMuted 6,17 ; lime 5,49 ; cyan 4,94 ; amber 3,78 ;
  errorText 5,44 (icones >= 3 : le corail 2,82 n'est pas utilise) ; `ink` sur lime 11,35, sur corail 5,83, sur
  ambre 7,81 (initiales et pastilles).
- Accessibilite : la barre est posee APRES le Navigator dans un `Stack` (un `ModalRoute` bloque la semantique de ce
  qui est peint avant lui : en `Column`, TalkBack ne voyait plus la barre). Libelles : « Synchronise », « 3 en
  attente d'envoi », « Notifications, 3 a traiter », « Compte de {nom} » (FR et EN).
- Goldens : aucun ecran n'est capture avec la barre (elle vit dans `app.dart`) ; les goldens existants ne changent pas.
