/**
 * D-13 : textes de repli (code) des e-mails d'authentification, ceux du contrat `x-emails` (docs/contracts/auth-mot-de-passe.openapi.json).
 * Des modeles de pack (`message_template`, canal email) pourront les remplacer plus tard ; ces textes ne portent aucune donnee personnelle
 * autre que le lien, et jamais de code.
 */
export type MailLang = 'fr' | 'en';
export type AuthEmailCode = 'auth_password_reset' | 'auth_password_changed' | 'auth_email_verify' | 'auth_account_exists';

export const AUTH_EMAILS: Record<AuthEmailCode, Record<MailLang, { subject: string; text: string }>> = {
  auth_email_verify: {
    fr: {
      subject: 'Confirmez votre adresse RecallFarm',
      text: "Bonjour, pour activer votre compte RecallFarm, ouvrez ce lien dans les 24 heures : {{link}}\nSi vous n'avez rien demandé, ignorez ce message.",
    },
    en: {
      subject: 'Confirm your RecallFarm address',
      text: 'Hello, to activate your RecallFarm account, open this link within 24 hours: {{link}}\nIf you did not ask for it, ignore this message.',
    },
  },
  auth_account_exists: {
    fr: {
      subject: 'Vous avez déjà un compte RecallFarm',
      text: "Bonjour, quelqu'un a voulu utiliser cette adresse pour un compte RecallFarm. Elle a déjà un compte. Si c'est vous, connectez-vous ou utilisez « Mot de passe oublié » : {{login_url}}\nSinon, ignorez ce message.",
    },
    en: {
      subject: 'You already have a RecallFarm account',
      text: 'Hello, someone tried to use this address for a RecallFarm account. It already has one. If it was you, log in or use "Forgot password": {{login_url}}\nOtherwise, ignore this message.',
    },
  },
  auth_password_reset: {
    fr: {
      subject: 'Choisissez un nouveau mot de passe RecallFarm',
      text: "Bonjour, pour choisir un nouveau mot de passe, ouvrez ce lien dans l'heure : {{link}}\nSi vous n'avez rien demandé, ignorez ce message : votre mot de passe ne change pas.",
    },
    en: {
      subject: 'Choose a new RecallFarm password',
      text: 'Hello, to choose a new password, open this link within the hour: {{link}}\nIf you did not ask for it, ignore this message: your password does not change.',
    },
  },
  auth_password_changed: {
    fr: {
      subject: 'Votre mot de passe RecallFarm a changé',
      text: "Bonjour, le mot de passe de votre compte RecallFarm vient de changer. Si ce n'est pas vous, utilisez tout de suite « Mot de passe oublié » : {{forgot_url}}",
    },
    en: {
      subject: 'Your RecallFarm password has changed',
      text: 'Hello, the password of your RecallFarm account has just changed. If it was not you, use "Forgot password" right away: {{forgot_url}}',
    },
  },
};

/** Page de connexion de la console, ou se trouve « Mot de passe oublie » (Q-MDP-10 : chemin a confirmer avec le web). */
export const FORGOT_PATH = '/admin/login';

/** Page de connexion citee par l'e-mail « Vous avez deja un compte » (meme page que l'oubli, Q-MDP-10). */
export const LOGIN_PATH = FORGOT_PATH;
