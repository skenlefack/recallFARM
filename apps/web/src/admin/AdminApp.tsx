import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import '../styles/admin.css';
import '../styles/studio.css';
import { RequireAuth } from './auth';
import { PaymentTrackerProvider } from './paymentTracker';
import AdminShell from './Shell';
import AggregatorDetail from './pages/AggregatorDetail';
import Aggregators from './pages/Aggregators';
import Alerts from './pages/Alerts';
import Dashboard from './pages/Dashboard';
import Exports from './pages/Exports';
import FarmDetail from './pages/FarmDetail';
import Farms from './pages/Farms';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import Reminders from './pages/Reminders';
import Notifications from './pages/Notifications';
import PaymentRouting from './pages/PaymentRouting';
import Payments from './pages/Payments';
import Subscriptions from './pages/Subscriptions';
import Users from './pages/Users';
import { Campaigns, Surveillance } from './pages/V2Pages';
import Experts from './experts/Experts';
import OrgParcours from '../org/parcours/OrgParcours';
import Catalogue, { OpenPack, StudioIndex } from '../studio/Catalogue';
import Workspace from '../studio/Workspace';
import { EmptyState } from '../components/ui';
import { Link } from 'react-router';

const ParcoursRoutes = lazy(() => import('../studio/parcours'));

function AdminNotFound() {
  return (
    <EmptyState title="Écran introuvable" action={<Link to="/admin" className="btn btn-primary">Retour au tableau de bord</Link>}>
      Cette adresse ne correspond à aucun écran de l'administration.
    </EmptyState>
  );
}

/** Everything under /admin (lazy-loaded chunk). */
export default function AdminApp() {
  return (
    <PaymentTrackerProvider>
    <Routes>
      <Route path="login" element={<Login />} />
      <Route path="mot-de-passe-oublie" element={<ForgotPassword />} />
      <Route
        path="studio/*"
        element={
          <RequireAuth>
            <Routes>
              <Route index element={<StudioIndex />} />
              <Route path="packs" element={<Catalogue />} />
              <Route path="p/:code" element={<OpenPack />} />
              <Route path="v/:versionId" element={<Workspace />} />
              <Route path="v/:versionId/:section" element={<Workspace />} />
              <Route path="parcours/*" element={<Suspense fallback={null}><ParcoursRoutes /></Suspense>} />
              <Route path="*" element={<StudioIndex />} />
            </Routes>
          </RequireAuth>
        }
      />
      <Route
        element={
          <RequireAuth>
            <AdminShell />
          </RequireAuth>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="exploitations" element={<Farms />} />
        <Route path="exploitations/:id" element={<FarmDetail />} />
        <Route path="rappels" element={<Reminders />} />
        <Route path="alertes" element={<Alerts />} />
        <Route path="campagnes" element={<Campaigns />} />
        <Route path="surveillance" element={<Surveillance />} />
        <Route path="abonnements" element={<Subscriptions />} />
        <Route path="paiements" element={<Payments />} />
        <Route path="agregateurs" element={<Aggregators />} />
        <Route path="agregateurs/:code" element={<AggregatorDetail />} />
        <Route path="routage" element={<PaymentRouting />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="exports" element={<Exports />} />
        <Route path="utilisateurs" element={<Users />} />
        <Route path="experts" element={<Experts />} />
        <Route path="parcours" element={<OrgParcours />} />
        <Route path="*" element={<AdminNotFound />} />
      </Route>
    </Routes>
    </PaymentTrackerProvider>
  );
}
