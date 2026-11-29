import { Route, Routes } from 'react-router-dom';
import { setTransport, type Transport } from '../api/client';
import { session } from '../api/session';
import { mockTransport } from '../mocks/server';
import { renderApp } from '../test/utils';
import AdminApp from './AdminApp';

/** Ouvre une session de test (comptes du serveur simule : u-aicha admin Structure, u-jeanmarc plateforme, u-mbarga veterinaire). */
export function login(user = 'u-aicha'): void {
  setTransport(mockTransport);
  session.setTokens(`mock-at.${user}.1`, `mock-rt.${user}.1`, 'login');
}

export function logout(): void {
  setTransport(null);
  session.clear();
}

/** Rend toute la console a l'adresse donnee. */
export function openAdmin(route: string) {
  return renderApp(
    <Routes>
      <Route path="/admin/*" element={<AdminApp />} />
    </Routes>,
    route,
  );
}

/** Transport dont les routes de donnees repondent 500 (l'authentification et /me passent). */
export const failingTransport: Transport = (method, url, init) =>
  /\/auth\/|\/me\b/.test(url)
    ? mockTransport(method, url, init)
    : Promise.resolve(new Response(JSON.stringify({ code: 'SRV', message: 'Panne' }), { status: 500, headers: { 'content-type': 'application/json' } }));
