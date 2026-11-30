import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { NOTE_MAX_LENGTH } from '../../../../shared/validation/LibraryChange';
import { MAX_TOOLCHAIN_VERSIONS } from '../../../../shared/validation/Toolchains';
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

export const TOOLCHAIN_REQUEST_DESCRIPTION = `Ask the owner to attach a toolchain your project lacks (the programs the image does not ship: ${CATALOG}) to the project of this session, at one version. Nothing is attached until the owner approves. It files one request, which waits in the owner's Inbox, and answers at once with "submitted as request N": you do not wait for the decision, so keep working without the toolchain. The decision reaches you later as a message from the hub. If the owner approves, the toolchain is attached to the project and is mounted in your next step, because the hub launches each step with the project's toolchains: it is not in the step that asked. If the owner rejects it, nothing changes, and the message carries their note, word for word, when they wrote one: if the note asks you to change the request, call toolchain_request again as it says; if it says no, or that you should not ask, do not ask again.

Which toolchains and versions you may ask for is the hub's own list: the owner's Settings › Toolchains, a toolchain of the catalog that the owner switched on, at a version on its allowed list. Ask for a name and version exactly as that list gives them (the catalog's name, such as "rust", and the version in its form, such as "1.98.1"). A request for anything else is refused and names what is available. You have one request waiting at a time: asking again replaces your earlier waiting request, which is then no longer waiting.

It acts on the project of your own session only: you cannot name another project, and it is read again on every call. It is refused, and nothing is asked, when the owner switched off asking for toolchains for your agent (checked on every call; a request still waiting when they switch it off is withdrawn and you are told by a message from the hub), when the session has no project, when the toolchain is not in the catalog, when the owner has switched the toolchain off, when the version is not on its allowed list (the owner adds versions in Settings › Toolchains; at most ${MAX_TOOLCHAIN_VERSIONS} per toolchain), when the project has that toolchain version attached already, when reason is empty or longer than ${NOTE_MAX_LENGTH} characters, or when you already have 25 changes of any kind waiting for the owner's decision, the most one agent may have. You cannot attach, detach or install a toolchain, add a version or switch a toolchain on or off yourself: only the owner does, and the hub downloads an approved version the first time a step needs it.`;

const inputShape = {
  toolchain: z
    .string()
    .min(1)
    .describe(
      `Required. The toolchain's catalog name, as Settings › Toolchains lists it (${CATALOG}). A name that is not in the catalog, or a toolchain the owner switched off, is refused with the list of what is available`,
    ),
  version: z
    .string()
    .min(1)
    .describe(
      'Required. One version on the toolchain\'s allowed list, in its own form (for example "1.98.1"); a version not on the list is refused with the list of what is available',
    ),
  reason: z
    .string()
    .min(1)
    .max(NOTE_MAX_LENGTH)
    .describe(
      `Required. Why the project needs this toolchain and what you will do with it, 1 to ${NOTE_MAX_LENGTH} characters, so the owner can decide; an empty one is refused`,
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
