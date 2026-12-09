import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { NOTE_MAX_LENGTH } from '../../../../shared/validation/LibraryChange';
import { namesOf } from '../../services/errors';
import { registry } from '../../toolchains/registry';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

const CATALOG = namesOf(registry.list().map(({ name }) => name));

export const TOOLCHAIN_REQUEST_DESCRIPTION = `Asks the owner to attach a toolchain the image lacks to this session's project, at one version. Nothing is attached until the owner approves. It answers at once with "submitted as request N": you do not wait. If approved, the toolchain is mounted from your next step, not the one that asked. If rejected, nothing changes, and the message carries the owner's note when they wrote one.

Refused, with nothing asked, when: the owner switched off asking for your agent; the session has no project; the toolchain is not in the catalog or is switched off; the version is not on its allowed list; or the project has that version attached already. A refusal for a toolchain or version names what is available.

It cannot add a version or switch a toolchain on: only the owner does.`;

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
