import ForgotPassword from '../../admin/pages/ForgotPassword';

/** « Mot de passe oublie » du site (/mot-de-passe-oublie) : meme page et meme API que la console, retour a /connexion. */
export default function SiteForgotPassword() {
  return <ForgotPassword site />;
}
