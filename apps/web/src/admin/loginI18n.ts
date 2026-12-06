import { extendDict } from '../lib/i18n';

/** Textes du choix du canal du code de connexion (SMS ou e-mail), par cles. Francais par defaut, anglais prepare. */
const FR: Record<string, string> = {
  'login.channel.legend': 'Comment recevoir le code ?',
  'login.channel.sms': 'Recevoir le code par SMS',
  'login.channel.email': 'Recevoir le code par e-mail',
  'login.intro': 'Nous envoyons un code à usage unique. Pas de mot de passe à retenir.',
  'login.sent.sms': 'Code envoyé par SMS au {phone}.',
  'login.sent.email': 'Si une adresse e-mail est enregistrée sur ce compte, le code vient d’y être envoyé. Pensez à regarder dans les courriers indésirables.',
  'login.code.sms': 'Code reçu par SMS',
  'login.code.email': 'Code reçu par e-mail',
  'login.switch.toEmail': 'Recevoir plutôt par e-mail',
  'login.switch.toSms': 'Recevoir plutôt par SMS',
  'login.sending': 'Envoi du code…',
};
const EN: Record<string, string> = {
  'login.channel.legend': 'How do you want to receive the code?',
  'login.channel.sms': 'Receive the code by SMS',
  'login.channel.email': 'Receive the code by e-mail',
  'login.intro': 'We send a one-time code. No password to remember.',
  'login.sent.sms': 'Code sent by SMS to {phone}.',
  'login.sent.email': 'If an e-mail address is registered on this account, the code has just been sent to it. Remember to check your spam folder.',
  'login.code.sms': 'Code received by SMS',
  'login.code.email': 'Code received by e-mail',
  'login.switch.toEmail': 'Receive by e-mail instead',
  'login.switch.toSms': 'Receive by SMS instead',
  'login.sending': 'Sending the code…',
};
extendDict('fr', FR);
extendDict('en', EN);
