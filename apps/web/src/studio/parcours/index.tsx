/** Routes du studio des parcours, sous /admin/studio/parcours. */
import { Navigate, Route, Routes } from 'react-router';
import ParcoursList from './ParcoursList';
import Structure from './Structure';
import ParcoursWorkspace, { OpenParcours } from './Workspace';

export default function ParcoursRoutes() {
  return (
    <Routes>
      <Route index element={<ParcoursList />} />
      <Route path="structure" element={<Structure />} />
      <Route path="p/:parcoursId" element={<OpenParcours />} />
      <Route path="v/:versionId" element={<ParcoursWorkspace />} />
      <Route path="v/:versionId/:section" element={<ParcoursWorkspace />} />
      <Route path="*" element={<Navigate to="/admin/studio/parcours" replace />} />
    </Routes>
  );
}
