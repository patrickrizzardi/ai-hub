// Not in the SDK's SDKMessage union, though the stream carries it: the delivery state of a message
// we pushed, keyed by the uuid we stamped on it. state goes queued, started, completed.
export interface CommandLifecycle {
  type: 'command_lifecycle';
  command_uuid: string;
  state: string;
}

export const isCommandLifecycle = (m: unknown): m is CommandLifecycle =>
  typeof m === 'object' &&
  m !== null &&
  'type' in m &&
  m.type === 'command_lifecycle' &&
  'command_uuid' in m &&
  typeof m.command_uuid === 'string' &&
  'state' in m &&
  typeof m.state === 'string';
