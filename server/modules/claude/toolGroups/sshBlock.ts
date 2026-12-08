/*
 * The SSH group's shared text (tool picker category shell, its four ssh tools), said once here and
 * not in each tool's description (tools/ssh.ts, sshFetch.ts, sshProbe.ts, sshAccessRequest.ts).
 * Every section's `tools` list says which tools the sentences are true of, and keys the section: it
 * is sent only to a run that holds one of them (toolBlocks.ts). The numbers come from the same
 * constants the code works to (hostAccess/sshLimits.ts).
 */
import { SSH_STREAM_MAX_BYTES } from '../../hostAccess/sshLimits';
import type { ToolBlock } from './toolBlocks';

const KIB = 1024;

// The paragraphs read "Each of <tools>: It ..." in the prompt, so each begins as a sentence about
// one tool.
const ACCESS_LEVELS = `It is about SSH access, which the owner grants your agent at one of two levels: observe is ssh_probe only; admin is ssh_probe, ssh and ssh_fetch.`;
const ON_THE_OWNERS_SERVER = `It runs on one of the owner's own servers, named in server as the owner named it; an unknown name is refused with the names the owner has. Every call checks your access again: once the owner has ended it, or lowered it below the level the tool needs, the call is refused and runs nothing. A call is also refused, with the reason named and nothing run, when the owner's SSH switch is off, the server's private key is missing, its host key is not confirmed (or changed since it was confirmed), or its address is blocked (the hub's own network is). The call waits until the work ends, then answers; work still running after timeoutSeconds is stopped and the call is refused with a timeout. Every call is recorded in the owner's server command log, with output scrubbed of the secret values the hub holds for the owner; a secret the hub does not hold is not scrubbed. It cannot upload files, open an interactive session, forward ports, or add or change servers, keys or access: the owner does those in the app.`;
const STREAMS = `It answers with the standard output, the standard error and the exit code; a non-zero exit is still an answer. Each stream is cut at ${SSH_STREAM_MAX_BYTES / KIB} KiB; when either was cut, truncated is true, the run was ended where the cut fell, and it has no exit code (shown as none).`;

export const sshBlock: ToolBlock = {
  id: 'sshTools',
  version: 1,
  sections: [
    // what the access is and its two levels
    {
      tools: ['ssh', 'ssh_probe', 'ssh_fetch', 'ssh_access_request'],
      text: ACCESS_LEVELS,
    },
    // a tool that connects to a server
    {
      tools: ['ssh', 'ssh_probe', 'ssh_fetch'],
      text: ON_THE_OWNERS_SERVER,
    },
    // a tool that answers with a run's output
    {
      tools: ['ssh', 'ssh_probe'],
      text: STREAMS,
    },
  ],
};
