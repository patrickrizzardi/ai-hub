import { expect, test } from 'bun:test';

import { ApiError } from '../../library/api/http';
import { databaseRefusalOf } from './databaseRefusal';

test('a refusal that names a field lands under that field only', () => {
  const refusal = databaseRefusalOf(
    new ApiError(400, 'Invalid request', [
      { path: 'database.port', message: 'Must be 1 to 65535' },
      { path: 'database.password', message: 'Must be one line' },
    ]),
    'direct',
  );
  expect(refusal).toEqual({
    problems: { port: 'Must be 1 to 65535' },
    passwordProblem: 'Must be one line',
    footMessage: null,
  });
});

test('a 409 about the bastion lands under the bastion field and in the foot', () => {
  const message =
    'The host key of server "prod-bastion" is not confirmed yet. Confirm it on the server\'s page';
  const refusal = databaseRefusalOf(new ApiError(409, message), 'bastion');
  expect(refusal.problems).toEqual({ bastion: message });
  expect(refusal.footMessage).toBe(message);
});

test('a 409 on a name already taken lands under the name, never under the bastion', () => {
  const message = 'You already have an MCP server with that name';
  const refusal = databaseRefusalOf(new ApiError(409, message), 'bastion');
  expect(refusal.problems).toEqual({ name: message });
});

test('a refusal that fits no field is worded in the foot', () => {
  const refusal = databaseRefusalOf(
    new ApiError(400, 'Invalid request', [{ path: 'database', message: 'Give only one address' }]),
    'direct',
  );
  expect(refusal.footMessage).toBe('Give only one address');
});

test('no refusal shows nothing', () => {
  expect(databaseRefusalOf(null, 'direct')).toEqual({
    problems: {},
    passwordProblem: null,
    footMessage: null,
  });
});
