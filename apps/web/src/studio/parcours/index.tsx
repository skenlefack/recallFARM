/** Routes du studio des parcours, sous /admin/studio/parcours. */
import { Navigate, Route, Routes, useParams } from 'react-router';
import ParcoursList from './ParcoursList';
import Structure from './Structure';
import ParcoursWorkspace, { OpenParcours } from './Workspace';

/** key = version : changer de version demonte l'espace (et enregistre ce qui reste) au lieu de reutiliser l'etat de l'ancienne. */
function KeyedWorkspace() {
  const { versionId = '' } = useParams();
  return <ParcoursWorkspace key={versionId} />;
}

export default function ParcoursRoutes() {
  return (
    <Routes>
      <Route index element={<ParcoursList />} />
      <Route path="structure" element={<Structure />} />
      <Route path="p/:parcoursId" element={<OpenParcours />} />
      <Route path="v/:versionId" element={<KeyedWorkspace />} />
      <Route path="v/:versionId/:section" element={<KeyedWorkspace />} />
      <Route path="*" element={<Navigate to="/admin/studio/parcours" replace />} />
    </Routes>
  );
}
