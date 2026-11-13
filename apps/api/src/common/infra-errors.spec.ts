import { isInfrastructureError, isTimeoutError } from './infra-errors';

describe('isInfrastructureError', () => {
  it.each([
    ['pool timeout', new Error('timeout exceeded when trying to connect')],
    ['connection terminated', new Error('Connection terminated unexpectedly')],
    ['client closed', new Error('Client was closed and is not queryable')],
    ['query read timeout', new Error('Query read timeout')],
    ['driver not connected', new Error('Driver not Connected')],
    ['ConnectionNotFoundError', Object.assign(new Error('Connection "default" was not found.'), { name: 'ConnectionNotFoundError' })],
    ['08006 connection failure', Object.assign(new Error('x'), { code: '08006' })],
    ['53100 disk full', { driverError: { code: '53100' } }],
    ['53200 out of memory', { driverError: { code: '53200' } }],
    ['53300 too many connections', { driverError: { code: '53300' } }],
    ['57014 statement timeout', { driverError: { code: '57014' } }],
    ['57P01 admin shutdown', Object.assign(new Error('x'), { code: '57P01' })],
    ['58030 io error', { driverError: { code: '58030' } }],
    ['40001 serialization', { driverError: { code: '40001' } }],
    ['40P01 deadlock', { driverError: { code: '40P01' } }],
    ['55P03 lock timeout', { driverError: { code: '55P03' } }],
    ['ECONNRESET', Object.assign(new Error('x'), { code: 'ECONNRESET' })],
    ['ECONNABORTED', Object.assign(new Error('x'), { code: 'ECONNABORTED' })],
    ['EHOSTUNREACH', Object.assign(new Error('x'), { code: 'EHOSTUNREACH' })],
    ['ENETUNREACH', Object.assign(new Error('x'), { code: 'ENETUNREACH' })],
    ['driver message', { driverError: { message: 'Client has encountered a connection error and is not queryable' } }],
  ])('%s is an infrastructure error', (_n, e) => expect(isInfrastructureError(e)).toBe(true));

  it.each([
    ['business error', new Error('La mortalité dépasse l’effectif')],
    ['unique violation', { driverError: { code: '23505' } }],
    ['invalid input', Object.assign(new Error('x'), { code: '22P02' })],
    ['54000 program limit exceeded (a bad request, not an outage)', { driverError: { code: '54000' } }],
    ['22003 numeric value out of range', { driverError: { code: '22003' } }],
    ['null', null],
    ['string', 'boom'],
  ])('%s is not', (_n, e) => expect(isInfrastructureError(e)).toBe(false));
});

describe('isTimeoutError', () => {
  it('recognises statement and lock timeouts only', () => {
    expect(isTimeoutError({ driverError: { code: '57014' } })).toBe(true);
    expect(isTimeoutError(Object.assign(new Error('x'), { code: '55P03' }))).toBe(true);
    expect(isTimeoutError({ driverError: { code: '40P01' } })).toBe(false);
    expect(isTimeoutError(new Error('timeout exceeded when trying to connect'))).toBe(false);
    expect(isTimeoutError(null)).toBe(false);
  });
});
