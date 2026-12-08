import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { NOTE_MAX_LENGTH } from '../../../../shared/validation/LibraryChange';
import { namesOf } from '../../services/errors';
import { registry } from '../../toolchains/registry';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * toolchain_request: an agent asks the owner to attach a toolchain its project lacks (for example
 * Rust) to the project of its own session (the work is sessions/toolchainRequests.ts). Every agent
 * has it. The description is everything the calling agent knows about the tool
 * (.claude/rules/tool-descriptions.md): what it does and returns, every refusal, what it cannot do,
 * and when and how the answer arrives.
 */

const CATALOG = namesOf(registry.list().map(({ name }) => name));

export const TOOLCHAIN_REQUEST_DESCRIPTION = `Asks the owner to attach a toolchain the image lacks to this session's project, at one version. Nothing is attached until the owner approves. It files one request, which waits in the owner's Inbox, and answers at once with "submitted as request N": you do not wait, so keep working without the toolchain. The decision reaches you later as a message from the hub. If approved, the toolchain is mounted from your next step, not the one that asked. If rejected, nothing changes, and the message carries the owner's note when they wrote one.

The project is always the session's own, read on every call. The toolchain must be one of the catalog the owner switched on in Settings › Toolchains, at a version on its allowed list, written as that list gives it. Refused, with nothing asked, when: the owner switched off asking for your agent (a request still waiting is then withdrawn and you are told by a hub message); the session has no project; the toolchain is not in the catalog or is switched off; the version is not on its allowed list; the project has that version attached already; the reason is empty or too long; or you already have 25 changes of any kind waiting for the owner's decision. A refusal for a toolchain or version names what is available. A new request replaces your earlier waiting one.

It cannot attach, detach or install a toolchain, add a version or switch a toolchain on or off: only the owner does.`;

const inputShape = {
  toolchain: z
    .string()
    .min(1)
    .describe(`The toolchain's catalog name (${CATALOG}), as Settings › Toolchains lists it`),
  version: z
    .string()
    .min(1)
    .describe(
      'One version on the toolchain\'s allowed list, in its own form (for example "1.98.1")',
    ),
  reason: z
    .string()
    .min(1)
    .max(NOTE_MAX_LENGTH)
    .describe(
      'Why the project needs this toolchain and what you will do with it, for the owner to decide',
    ),
};

export const toolchainRequestTool = (ops: HubOps): ReturnType<typeof tool<typeof inputShape>> =>
  tool('toolchain_request', TOOLCHAIN_REQUEST_DESCRIPTION, inputShape, async (input) => {
    try {
      const { text } = await ops.toolchainRequest({
        toolchain: input.toolchain,
        version: input.version,
        reason: input.reason,
      });
      return toolText(text);
    } catch (error) {
      return failure('toolchain_request refused', error);
    }
  });
