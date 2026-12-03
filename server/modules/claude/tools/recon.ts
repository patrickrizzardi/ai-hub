import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { RECON_CAPS } from '../../recon/recon';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * recon: reads a project's code at one commit and returns citations pinned to it (recon/recon.ts).
 * Granted by attaching it to the agent (shared/validation/Claude.ts attachedHubTools).
 */

export const RECON_DESCRIPTION = `Read a project's code and get back citations you can trust. Read-only: it reads the project's repository in the hub at the tip of its default branch and changes nothing. The answer's first line states the commit sha it was read at, and it ends with a citations list, one path:startLine-endLine per line (a folder is its bare path). Those citations are exactly what a card's links take: when you plan, answer R6 (where you looked) with what you searched for here, and paste the citations into the cards' touches paths in O9 (the hub stamps each card with the commit it was filed at, and a worker re-reads a citation only if its file changed since). Each request is one of: path (a file or a folder: a file gives numbered lines, fromLine picks where to start, at most ${RECON_CAPS.lines} lines or ${RECON_CAPS.excerptBytes} bytes at a time; a folder lists up to ${RECON_CAPS.entries} entries), grep (an extended regular expression, case-sensitive, over the text files of the commit, optionally only under the path in; at most ${RECON_CAPS.hits} matches, each with its path and line), or paths (up to ${RECON_CAPS.pathsPerRequest} paths read together, with question as a label for what you are after; recon only reads, it does not answer the question). A call takes at most ${RECON_CAPS.requests} requests and returns at most ${RECON_CAPS.callBytes} bytes; whatever a cap cuts the answer says where. Paths are relative to the repository root. Refused with the reason, per request: a path outside the repository (absolute, with .. or . segments), one that does not exist at that commit, a binary file, a symlink (never followed) or submodule. It reads the caller's own project, or the project named by projectId, which must be attached to you. It cannot write, read anything outside the project's repository (no other projects, files on disk, or the web), run code, or answer questions: it returns text and citations only. If the hub has no repository of the project it can read, or git fails, the answer is one line saying so, with no sha and no citations. Uncommitted work in a worktree is not seen: it reads committed code only.`;

const request = z
  .object({
    path: z
      .string()
      .optional()
      .describe(
        'A file or a folder, relative to the repository root, such as server/modules/board',
      ),
    fromLine: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('With path on a file: the first line to show (1 when left out)'),
    grep: z
      .string()
      .optional()
      .describe('An extended regular expression to search the commit for, case-sensitive'),
    in: z
      .string()
      .optional()
      .describe(
        'With grep: only search under this file or folder (the whole repository when left out)',
      ),
    paths: z
      .array(z.string())
      .optional()
      .describe(`1 to ${RECON_CAPS.pathsPerRequest} files or folders to read together`),
    question: z
      .string()
      .optional()
      .describe(
        'With paths: what you are looking for, printed above them as a label; not answered',
      ),
  })
  .describe('Name exactly one of path, grep or paths');

const inputSchema = {
  requests: z
    .array(request)
    .min(1)
    .max(RECON_CAPS.requests)
    .describe(`1 to ${RECON_CAPS.requests} requests, answered in order`),
  projectId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'A project attached to you (by hand or through your org group), from change_project with no argument. Left out: the project your session is in',
    ),
};

export const reconTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('recon', RECON_DESCRIPTION, inputSchema, async ({ projectId, requests }) => {
    try {
      return toolText(await ops.recon({ projectId, requests }));
    } catch (error) {
      return failure('Recon refused', error);
    }
  });
