import { isInfrastructureError } from './infra-errors';

describe('isInfrastructureError', () => {
  it.each([
    ['pool timeout', new Error('timeout exceeded when trying to connect')],
    ['connection terminated', new Error('Connection terminated unexpectedly')],
    ['08006 connection failure', Object.assign(new Error('x'), { code: '08006' })],
    ['57P01 admin shutdown', Object.assign(new Error('x'), { code: '57P01' })],
    ['40001 serialization', { driverError: { code: '40001' } }],
    ['40P01 deadlock', { driverError: { code: '40P01' } }],
    ['ECONNRESET', Object.assign(new Error('x'), { code: 'ECONNRESET' })],
    ['driver message', { driverError: { message: 'Client has encountered a connection error and is not queryable' } }],
  ])('%s is an infrastructure error', (_n, e) => expect(isInfrastructureError(e)).toBe(true));

  it.each([
    ['business error', new Error('La mortalité dépasse l’effectif')],
    ['unique violation', { driverError: { code: '23505' } }],
    ['invalid input', Object.assign(new Error('x'), { code: '22P02' })],
    ['null', null],
    ['string', 'boom'],
  ])('%s is not', (_n, e) => expect(isInfrastructureError(e)).toBe(false));
});
