import { expect, test } from 'bun:test';

import { ApiError } from '../../library/api/http';
import { refusalForFoot, sshServerError } from './sshErrors';

// Bug: the hub's 404 and 409 about the picked SSH server name no field, so they land in the dialog's
// foot instead of under the server picker; or a refusal about the MCP server itself lands there.
// Tier: Medium (which field an error belongs to).
test('a refusal about the picked SSH server shows under the picker, not in the foot', () => {
  const noKey = new ApiError(409, 'Server "box" has no private key yet');
  const unknown = new ApiError(404, 'No such server');
  const mcpGone = new ApiError(404, 'No such MCP server');
  const badPort = new ApiError(400, 'Invalid', [
    { path: 'ssh.port', message: 'Must be 1 to 65535' },
  ]);

  expect(sshServerError(noKey)).toBe('Server "box" has no private key yet');
  expect(sshServerError(unknown)).toBe('No such server');
  expect(sshServerError(mcpGone)).toBeNull();
  expect(sshServerError(badPort)).toBeNull();
  expect(sshServerError(null)).toBeNull();

  expect(refusalForFoot(noKey, true)).toBeNull();
  expect(refusalForFoot(noKey, false)).toBe(noKey);
  expect(refusalForFoot(mcpGone, true)).toBe(mcpGone);
});
