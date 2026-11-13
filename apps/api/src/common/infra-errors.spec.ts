import { isInfrastructureError, isRetryableTransactionError } from './infra-errors';

describe('isInfrastructureError', () => {
  it.each([
    ['pool timeout', new Error('timeout exceeded when trying to connect')],
    ['connection terminated', new Error('Connection terminated unexpectedly')],
    ['client closed', new Error('Client was closed and is not queryable')],
    ['query read timeout', new Error('Query read timeout')],
    ['08006 connection failure', Object.assign(new Error('x'), { code: '08006' })],
    ['53100 disk full', { driverError: { code: '53100' } }],
    ['53200 out of memory', { driverError: { code: '53200' } }],
    ['53300 too many connections', { driverError: { code: '53300' } }],
    ['57014 statement timeout', { driverError: { code: '57014' } }],
    ['57P01 admin shutdown', Object.assign(new Error('x'), { code: '57P01' })],
    ['58030 io error', { driverError: { code: '58030' } }],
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

describe('isRetryableTransactionError', () => {
  it('retries deadlocks and serialization failures only', () => {
    expect(isRetryableTransactionError({ driverError: { code: '40P01' } })).toBe(true);
    expect(isRetryableTransactionError(Object.assign(new Error('x'), { code: '40001' }))).toBe(true);
    expect(isRetryableTransactionError({ driverError: { code: '57P01' } })).toBe(false);
    expect(isRetryableTransactionError(new Error('x'))).toBe(false);
    expect(isRetryableTransactionError(null)).toBe(false);
  });
});
