/**
 * req.ip derriere le gateway nginx (revue securite) : le plafond OTP par IP repose sur req.ip. Le gateway ajoute l'IP reelle A DROITE de
 * X-Forwarded-For ($proxy_add_x_forwarded_for) ; avec un nombre de sauts explicite (TRUST_PROXY_HOPS=1) seules cette entree est crue,
 * les entrees de gauche (forgees par le client) sont ignorees. `true` ferait confiance a n'importe quelle entree.
 */
import express from 'express';
import request from 'supertest';

function appWith(trustProxy: number | boolean) {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.get('/ip', (req, res) => {
    res.json({ ip: req.ip });
  });
  return request(app);
}

describe('trust proxy : req.ip et X-Forwarded-For', () => {
  it('1 saut (gateway) : seule l\'entree ajoutee par le proxy est crue, une entree forgee a gauche est ignoree', async () => {
    const r = await appWith(1).get('/ip').set('X-Forwarded-For', '6.6.6.6, 203.0.113.7');
    expect(r.body.ip).toBe('203.0.113.7');
    // plusieurs entrees forgees : toujours la derniere (ajoutee par le gateway)
    const forged = await appWith(1).get('/ip').set('X-Forwarded-For', '1.1.1.1, 2.2.2.2, 3.3.3.3, 198.51.100.9');
    expect(forged.body.ip).toBe('198.51.100.9');
  });

  it('0 saut (API exposee directement) : X-Forwarded-For est ignore, req.ip est l\'adresse de la connexion', async () => {
    const r = await appWith(0).get('/ip').set('X-Forwarded-For', '6.6.6.6');
    expect(r.body.ip).not.toBe('6.6.6.6');
    expect(r.body.ip).toMatch(/127\.0\.0\.1|::1/);
  });

  it('`true` serait contournable : la premiere entree (forgee) est creee, d\'ou le nombre de sauts explicite', async () => {
    const r = await appWith(true).get('/ip').set('X-Forwarded-For', '6.6.6.6, 203.0.113.7');
    expect(r.body.ip).toBe('6.6.6.6'); // c'est exactement ce que la configuration interdit
  });
});
