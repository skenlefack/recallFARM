import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import { AuthProvider } from './admin/auth';
import { ToastProvider } from './components/ui';
import Home from './pages/public/Home';

const Verify = lazy(() => import('./pages/public/Verify'));
const Signup = lazy(() => import('./pages/public/Signup'));
const ConfirmEmail = lazy(() => import('./pages/public/ConfirmEmail'));
const SiteForgot = lazy(() => import('./pages/public/SiteForgotPassword'));
const SiteLogin = lazy(() => import('./pages/public/SiteLogin'));
const Conditions = lazy(() => import('./pages/public/Legal').then((m) => ({ default: m.Conditions })));
const Confidentialite = lazy(() => import('./pages/public/Legal').then((m) => ({ default: m.Confidentialite })));
const Partners = lazy(() => import('./pages/public/Partners'));
const NotFound = lazy(() => import('./pages/public/NotFound'));
const ResetPassword = lazy(() => import('./pages/public/ResetPassword'));
const AdminApp = lazy(() => import('./admin/AdminApp'));

function PageLoader() {
  return (
    <div className="page-loader" role="status" aria-label="Chargement">
      <span className="page-loader-ring" />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/inscription" element={<Signup />} />
            <Route path="/compte/confirmer" element={<ConfirmEmail />} />
            <Route path="/conditions" element={<Conditions />} />
            <Route path="/confidentialite" element={<Confidentialite />} />
            <Route path="/partenaires" element={<Partners />} />
            <Route path="/connexion" element={<SiteLogin />} />
            <Route path="/mot-de-passe-oublie" element={<SiteForgot />} />
            <Route path="/verifier" element={<Verify />} />
            <Route path="/compte/nouveau-mot-de-passe" element={<ResetPassword />} />
            <Route path="/admin/*" element={<AdminApp />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </ToastProvider>
    </AuthProvider>
  );
}
