import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SHARED_IMAGE_META } from '../toolEvents';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * share_image: shows the owner an image the agent saved in its working directory or its sandbox
 * /tmp or HOME, in the session's chat, under this call (sessions/hubImages.ts, images/share.ts). Granted by attaching it to the agent
 * (shared/validation/Claude.ts attachedHubTools). The bytes are copied into the hub when it is
 * called. The result's `_meta` carries the image's id under SHARED_IMAGE_META, which the model never
 * reads and a reloaded transcript shows the image by (sessions/transcript.ts).
 */

export const SHARE_IMAGE_DESCRIPTION =
  "Show the owner an image you made, such as a screenshot, in this session's chat, right under this call. You have this tool because the owner attached it to you on your Tools tab. Save the image first in a folder the hub reads: your working directory (a worktree or scratch folder you can write; a project's shared folder is read-only, so you cannot save there, though you can share an image already in it), or your own /tmp or HOME folder. Then give its path: relative to your working directory, or absolute (/tmp/shot.png, or a path under your HOME). Anything that resolves outside those folders is refused, a symlink included. It must be a PNG, JPEG, GIF or WebP file (never SVG) of at most 10 MB and 50 megapixels that decodes whole. The hub copies the file when you call, so changing or deleting it afterwards changes nothing shown; your /tmp and HOME are removed when your run ends, so share from them before you finish. It answers at once with the image's id and its width × height in pixels, after the owner's chat already shows it. A shared image cannot be deleted through the API; deleting the session removes it. No hub tool sends images to another agent. The tool takes no caption: say what the image shows in your reply.";

const inputSchema = {
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe(
      'The image file, 1 to 4096 characters: relative to your working directory (screenshots/login.png), or absolute inside it, your /tmp (/tmp/login.png) or your HOME',
    ),
};

export const shareImageTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('share_image', SHARE_IMAGE_DESCRIPTION, inputSchema, async ({ path }) => {
    try {
      const image = await ops.shareImage(path);
      return {
        ...toolText(
          `Shared ${image.path ?? path} (${image.width} × ${image.height} pixels, ${image.mime}) with the owner. imageId: ${image.id}`,
        ),
        _meta: { [SHARED_IMAGE_META]: image.id },
      };
    } catch (error) {
      return failure('Share refused', error);
    }
  });
