import { extendDict } from './i18n';

/** Textes de la page « Devenir partenaire » (fr par defaut, en par cles). Aucun chiffre, aucun prix, aucune promesse hors produit. */
const FR = {
  'partners.doc': 'Devenir partenaire · RecallFarm',
  'partners.title': 'Devenir partenaire',
  'partners.lead': 'RecallFarm aide les éleveurs à ne rater aucun vaccin, même sans réseau. Nous ne le faisons pas seuls : ce sont les coopératives, les vétérinaires et les services de santé animale qui connaissent le terrain.',
  'partners.who': 'Qui peut devenir partenaire',
  'partners.who.coop.title': 'Coopératives, associations et projets d’élevage',
  'partners.who.coop': 'Vous suivez des dizaines ou des centaines d’éleveurs. Avec le mode agent, un animateur peut saisir pour un éleveur sans smartphone ; vous inscrivez vos membres en une fois à partir d’un fichier ; vous voyez où les rappels sont faits et où ils manquent.',
  'partners.who.vet.title': 'Vétérinaires',
  'partners.who.vet': 'Vous suivez une clientèle d’éleveurs et de propriétaires d’animaux de compagnie. Vous retrouvez les rappels manqués avant votre tournée, et vous établissez des certificats de vaccination qui se vérifient avec un code QR.',
  'partners.who.gov.title': 'Services vétérinaires et institutions',
  'partners.who.gov': 'Vous suivez la santé animale d’un territoire. RecallFarm peut vous donner des chiffres agrégés, jamais d’informations sur un éleveur : aucun chiffre n’est donné quand moins de cinq exploitations sont concernées, et seulement si les éleveurs ont donné leur accord.',
  'partners.who.iot.title': 'Installateurs de capteurs et de caméras',
  'partners.who.iot': 'Vous posez du matériel dans les poulaillers, les porcheries ou les chenils. Nous cherchons des installateurs pour la « ferme connectée » ; le kit et le forfait se discutent sur devis.',
  'partners.who.pay.title': 'Opérateurs de paiement mobile',
  'partners.who.pay': 'Vous proposez le paiement par mobile money. RecallFarm sait travailler avec plusieurs agrégateurs de paiement, choisis pays par pays.',
  'partners.together': 'Ce que nous faisons ensemble',
  'partners.together.body': 'Nous commençons petit : un premier groupe d’éleveurs, des rappels réglés sur les règles de votre pays et de votre filière, puis nous regardons ensemble ce qui marche et ce qu’il faut corriger. Les règles sont des paramètres que nous ajustons avec vous, sans attendre une nouvelle version de l’application.',
  'partners.brings': 'Ce que RecallFarm apporte',
  'partners.brings.1': 'Une application qui fonctionne sans réseau : les saisies sont gardées sur le téléphone et envoyées quand le réseau revient.',
  'partners.brings.2': 'Des rappels de vaccins et de soins par l’application et par SMS, adaptés à chaque espèce et à chaque pays.',
  'partners.brings.3': 'Le paiement par mobile money, selon les opérateurs de chaque pays.',
  'partners.brings.4': 'Des données protégées : l’éleveur donne son accord avant tout partage, et les chiffres partagés sont toujours agrégés.',
  'partners.contact': 'Parlons-en',
  'partners.contact.body': 'Laissez votre numéro : un conseiller vous rappelle pour comprendre votre situation et voir ce que nous pouvons faire ensemble.',
} as const satisfies Record<string, string>;

const EN: Record<keyof typeof FR, string> = {
  'partners.doc': 'Become a partner · RecallFarm',
  'partners.title': 'Become a partner',
  'partners.lead': 'RecallFarm helps farmers never miss a vaccine, even without a network. We do not do it alone: cooperatives, vets and animal health services know the field.',
  'partners.who': 'Who can become a partner',
  'partners.who.coop.title': 'Cooperatives, associations and farming projects',
  'partners.who.coop': 'You follow dozens or hundreds of farmers. With agent mode, a field worker can enter data for a farmer without a smartphone; you enrol your members at once from a file; you see where reminders are done and where they are missing.',
  'partners.who.vet.title': 'Vets',
  'partners.who.vet': 'You look after a clientele of farmers and pet owners. You find missed reminders before your round, and you issue vaccination certificates that can be checked with a QR code.',
  'partners.who.gov.title': 'Veterinary services and institutions',
  'partners.who.gov': 'You follow animal health across a territory. RecallFarm can give you aggregated figures, never information about one farmer: no figure is given when fewer than five farms are concerned, and only if the farmers have agreed.',
  'partners.who.iot.title': 'Sensor and camera installers',
  'partners.who.iot': 'You install equipment in poultry houses, pig pens or kennels. We are looking for installers for the “connected farm”; the kit and the plan are discussed on quotation.',
  'partners.who.pay.title': 'Mobile payment operators',
  'partners.who.pay': 'You offer mobile money payment. RecallFarm can work with several payment aggregators, chosen country by country.',
  'partners.together': 'What we do together',
  'partners.together.body': 'We start small: a first group of farmers, reminders set to the rules of your country and your sector, then we look together at what works and what to fix. The rules are settings we adjust with you, without waiting for a new version of the app.',
  'partners.brings': 'What RecallFarm brings',
  'partners.brings.1': 'An app that works without a network: entries are kept on the phone and sent when the network comes back.',
  'partners.brings.2': 'Vaccine and care reminders through the app and by SMS, adapted to each species and each country.',
  'partners.brings.3': 'Mobile money payment, depending on the operators of each country.',
  'partners.brings.4': 'Protected data: the farmer agrees before anything is shared, and shared figures are always aggregated.',
  'partners.contact': 'Let us talk',
  'partners.contact.body': 'Leave your number: an adviser calls you back to understand your situation and see what we can do together.',
};

let loaded = false;
export function ensurePartnersTexts(): void {
  if (loaded) return;
  loaded = true;
  extendDict('fr', FR);
  extendDict('en', EN);
}
