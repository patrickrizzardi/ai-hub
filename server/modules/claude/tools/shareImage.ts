import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SHARED_IMAGE_META } from '../toolEvents';
import { toolText } from './contract';
import type { HubOps } from './contract';
import { refusedShare } from './shareRefusal';

/*
 * share_image: shows the owner an image the agent saved in its working directory, its sandbox
 * /tmp or HOME, or its run's tool-results folder, in the session's chat, under this call (sessions/hubImages.ts, images/share.ts).
 * Every agent has it (shared/validation/Claude.ts alwaysOnHubTools). The bytes are copied into the hub when it is
 * called. The result's `_meta` carries the image's id under SHARED_IMAGE_META, which the model never
 * reads and a reloaded transcript shows the image by (sessions/transcript.ts).
 */

export const SHARE_IMAGE_DESCRIPTION =
  "Show the owner an image you made, such as a screenshot. It must be a PNG, JPEG, GIF or WebP file (never SVG) of at most 10 MB and 50 megapixels that decodes whole. An animated GIF is kept as it is and plays in the chat; for a longer clip, share a video with share_file. Answers with the image's id and its width × height in pixels.";

const inputSchema = {
  path: z.string().min(1).max(4096).describe('Where you saved it'),
};

export const shareImageTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('share_image', SHARE_IMAGE_DESCRIPTION, inputSchema, async ({ path }) => {
    try {
      const image = await ops.shareImage(path);
      return {
        ...toolText(
          `Shared ${image.path ?? path} (${image.width} × ${image.height} pixels, ${image.mime}) with the owner. imageId: ${image.id} (copy it exactly if you pass it to forward_image)`,
        ),
        _meta: { [SHARED_IMAGE_META]: image.id },
      };
    } catch (error) {
      return refusedShare(path, error);
    }
  });
