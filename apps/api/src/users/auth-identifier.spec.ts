/** parseIdentifier (POST /auth/login, /auth/password/forgot) : numero E.164 ou adresse, normalises ; la forme seule est jugee, aucun pays suppose. */
import { AppError } from '../common/errors';
import { parseIdentifier } from './auth-password.service';

const fieldsOf = (raw: string): Record<string, string> | undefined => {
  try {
    parseIdentifier(raw);
    return undefined;
  } catch (e) {
    return (e as AppError).extra.fields;
  }
};

describe('parseIdentifier', () => {
  it('numero E.164 (espaces et tirets retires) ou adresse (espaces retires, minuscules)', () => {
    expect(parseIdentifier('+237 690 000 001')).toEqual({ kind: 'phone', value: '+237690000001' });
    expect(parseIdentifier('+33-6-12-34-56-78')).toEqual({ kind: 'phone', value: '+33612345678' });
    expect(parseIdentifier('  Awa.Eleveuse@Exemple-Ferme.CM ')).toEqual({ kind: 'email', value: 'awa.eleveuse@exemple-ferme.cm' });
  });

  it('refus de forme : 422 fields.identifier, sans rien dire d un compte', () => {
    for (const bad of ['', 'pas un identifiant', '690000001', '+0690000001', '+12', 'a@b', '@exemple.cm', 'a b@exemple.cm', 'a@@exemple.cm']) {
      expect(fieldsOf(bad)?.identifier).toBeDefined();
    }
  });
});
