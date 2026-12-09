/** Mini dictionnaire fr/en (le francais est la langue par defaut ; l'anglais est prepare par cles). */
import { PAYMENT_EN, PAYMENT_FR } from './i18n-payments';
import { STUDIO_EN, STUDIO_FR } from './i18n-studio';

export type Locale = 'fr' | 'en';

const DICT: Record<Locale, Record<string, string>> = {
  fr: {
    'footer.charter': 'Charte des données',
    'footer.terms': "Conditions d'utilisation",
    'footer.partner': 'Devenir partenaire',
    'lead.err.phone': 'Saisissez le numéro complet, précédé de + et de l’indicatif de votre pays.',
    'lead.placeholder': '+ indicatif du pays, puis le numéro',
    'lead.done.title': "C'est noté.",
    'lead.done.body': 'Un conseiller vous rappelle au {phone} dans les meilleurs délais.',
    'pay.init.title': 'Paiement refusé',
    'pay.init.body': "Votre opérateur n'a pas accepté la demande. Aucun montant n'a été prélevé. Vérifiez le numéro puis réessayez.",
    'pay.pending.title': 'Paiement en cours de vérification',
    'pay.pending.body': "Nous n'avons pas pu joindre votre opérateur. Ne payez pas une deuxième fois : nous suivons votre paiement et vous prévenons dès qu'il est confirmé.",
    'pay.confirmed': 'Paiement confirmé.',
    'pay.sending': 'Envoi de la demande…',
    'pay.pay': 'Payer',
    'pay.retry': 'Réessayer',
    'pay.method.legend': 'Moyen de paiement',
    'pay.method.none': 'Aucun moyen de paiement disponible pour le moment.',
    'pay.method.loading': 'Chargement des moyens de paiement…',
    'pay.number': 'Numéro {method}',
    'pay.footnote': 'Paiement par {methods}. Les prix Structure dépendent du nombre d’éleveurs suivis.',
    'pay.footnote.none': 'Les prix Structure dépendent du nombre d’éleveurs suivis.',
    'studio.warnings.title.one': '1 avertissement, qui ne bloque pas la publication',
    'studio.warnings.title.many': '{count} avertissements, qui ne bloquent pas la publication',
    ...PAYMENT_FR,
    ...STUDIO_FR,
  },
  en: {
    'footer.charter': 'Data charter',
    'footer.terms': 'Terms of use',
    'footer.partner': 'Become a partner',
    'lead.err.phone': 'Enter the full number, preceded by + and your country code.',
    'lead.placeholder': '+ country code, then the number',
    'lead.done.title': 'Noted.',
    'lead.done.body': 'An adviser will call you back on {phone} as soon as possible.',
    'pay.init.title': 'Payment declined',
    'pay.init.body': 'Your operator did not accept the request. Nothing was charged. Check the number and try again.',
    'pay.pending.title': 'Payment being checked',
    'pay.pending.body': 'We could not reach your operator. Do not pay twice: we are tracking your payment and will tell you as soon as it is confirmed.',
    'pay.confirmed': 'Payment confirmed.',
    'pay.sending': 'Sending the request…',
    'pay.pay': 'Pay',
    'pay.retry': 'Try again',
    'pay.method.legend': 'Payment method',
    'pay.method.none': 'No payment method available right now.',
    'pay.method.loading': 'Loading payment methods…',
    'pay.number': '{method} number',
    'pay.footnote': 'Pay with {methods}. Structure prices depend on the number of farmers followed.',
    'pay.footnote.none': 'Structure prices depend on the number of farmers followed.',
    'studio.warnings.title.one': '1 warning, which does not block publishing',
    'studio.warnings.title.many': '{count} warnings, which do not block publishing',
    ...PAYMENT_EN,
    ...STUDIO_EN,
  },
};

/** Un module charge a la demande (console d'administration) ajoute ses textes sans alourdir le site public. */
export function extendDict(l: Locale, entries: Record<string, string>): void {
  if (import.meta.env.DEV) {
    const dup = Object.keys(entries).filter((k) => k in DICT[l]);
    if (dup.length) throw new Error(`Cles i18n deja definies (${l}) : ${dup.join(', ')}`);
  }
  Object.assign(DICT[l], entries);
}

let locale: Locale = 'fr';
export function setLocale(l: Locale): void {
  locale = l;
}
export function getLocale(): Locale {
  return locale;
}

/** Traduit dans une langue donnee (pages dont la langue se choisit localement, ex. les textes juridiques). */
export function tIn(l: Locale, key: string, vars?: Record<string, string>): string {
  const raw = DICT[l][key] ?? DICT.fr[key] ?? key;
  return vars ? raw.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '') : raw;
}

export function t(key: string, vars?: Record<string, string>): string {
  const raw = DICT[locale][key] ?? DICT.fr[key] ?? key;
  return vars ? raw.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '') : raw;
}
