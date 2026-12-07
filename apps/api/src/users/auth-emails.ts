/**
 * D-13 : textes de repli (code) des e-mails d'authentification, ceux du contrat `x-emails` (docs/contracts/auth-mot-de-passe.openapi.json).
 * Des modeles de pack (`message_template`, canal email) pourront les remplacer plus tard ; ces textes ne portent aucune donnee personnelle
 * autre que le lien, et jamais de code.
 */
export type MailLang = 'fr' | 'en';
export type AuthEmailCode = 'auth_password_reset' | 'auth_password_changed';

export const AUTH_EMAILS: Record<AuthEmailCode, Record<MailLang, { subject: string; text: string }>> = {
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
