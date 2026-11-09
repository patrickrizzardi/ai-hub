import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SHARED_IMAGE_META } from '../toolEvents';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * share_image: shows the owner an image the agent saved, in the session's chat, under this call
 * (sessions/hubImages.ts, images/share.ts). Granted by attaching it to the agent
 * (shared/validation/Claude.ts attachedHubTools). The bytes are copied into the hub when it is
 * called. The result's `_meta` carries the image's id under SHARED_IMAGE_META, which the model never
 * reads and a reloaded transcript shows the image by (sessions/transcript.ts).
 */

export const SHARE_IMAGE_DESCRIPTION =
  "Show the owner an image you made, such as a screenshot, in this session's chat, right under this call. Save the file inside your working directory first, not in /tmp (the hub cannot read /tmp, and it is emptied when your run ends), then give its path, relative to your working directory or absolute inside it. It must be a PNG, JPEG, GIF or WebP file (never SVG) of at most 10 MB and 50 megapixels that decodes whole; a symlink is followed only while it stays inside your working directory, and anything outside it is refused. The hub copies the file when you call, so changing or deleting the file afterwards changes nothing shown. It answers at once with the image's id and its size. It shows the image to the owner only: it does not send it to another agent, and a shared image cannot be removed. Say what the image shows in your reply, since the tool takes no caption.";

const inputSchema = {
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe(
      'The image file, relative to your working directory or an absolute path inside it, such as screenshots/login.png',
    ),
};

export const shareImageTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('share_image', SHARE_IMAGE_DESCRIPTION, inputSchema, async ({ path }) => {
    try {
      const image = await ops.shareImage(path);
      return {
        ...toolText(
          `Shared ${image.path ?? path} (${image.width} x ${image.height}, ${image.mime}) with the owner. imageId: ${image.id}`,
        ),
        _meta: { [SHARED_IMAGE_META]: image.id },
      };
    } catch (error) {
      return failure('Share refused', error);
    }
  });
