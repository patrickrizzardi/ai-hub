import type { Emit } from './noting';

// Where the events go of a run the hub starts or feeds for a session no connection ran in this
// process (see dispatch.ts header); set by the transport, and the hub's own attach (sessions/verifiers.ts).
let hubAttach: (sessionId: string) => Emit = () => () => undefined;
export const setHubAttach = (attach: (sessionId: string) => Emit): void => {
  hubAttach = attach;
};
export const hubAttachOf = (sessionId: string): Emit => hubAttach(sessionId);
