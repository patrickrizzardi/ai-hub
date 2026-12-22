import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ARCHIVE_MIMES,
  FILE_MAX_BYTES_OF_KIND,
  PDF_MAX_PAGES,
  TEXT_FILE_EXTENSIONS,
  VIDEO_MIMES,
} from '../../../../shared/validation/SessionFile';
import { SHARED_FILE_META } from '../toolEvents';
import { toolText } from './contract';
import type { HubOps } from './contract';
import { refusedShare } from './shareRefusal';

/*
 * share_file: shows the owner a file the agent saved in its working directory, its sandbox /tmp or
 * HOME, or its run's tool-results folder, in the session's chat, under this call, and gives the
 * agent its id to pass on (sessions/hubImages.ts, files/share.ts). It is share_image for a file.
 * Every agent has it (shared/validation/Claude.ts alwaysOnHubTools). The bytes are copied into the
 * hub when it is called. The result's `_meta` carries the file's id under SHARED_FILE_META, which
 * the model never reads and a reloaded transcript shows the file by (sessions/transcript.ts).
 */

const MIB = 1024 * 1024;
const KILOBYTE = 1024;

export const SHARE_FILE_DESCRIPTION = `Show the owner a file you made, such as a report, a PDF, a video or a zip. The hub takes the same files the owner can attach and checks them the same way, by their bytes, not their name: a PDF (at most ${FILE_MAX_BYTES_OF_KIND.pdf / MIB} MB and ${PDF_MAX_PAGES} pages, not password-protected), a Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file (at most ${FILE_MAX_BYTES_OF_KIND.docx / MIB} MB, with text a reader can read, and at most ${FILE_MAX_BYTES_OF_KIND.text / KILOBYTE} KB of it once converted: images, charts, comments and formulas are not kept in the text), or a UTF-8 text file (at most ${FILE_MAX_BYTES_OF_KIND.text / KILOBYTE} KB, no binary data) whose name ends in .${TEXT_FILE_EXTENSIONS.slice(0, 8).join(', .')} or another common text extension such as source code. It also takes what the owner cannot attach: a video, .${Object.keys(VIDEO_MIMES).join(', .')} (at most ${FILE_MAX_BYTES_OF_KIND.video / MIB} MB), which plays in the chat, and an archive, .${Object.keys(ARCHIVE_MIMES).join(', .')} (at most ${FILE_MAX_BYTES_OF_KIND.archive / MIB} MB), which the owner downloads; nothing in either is read, and neither can be passed to an agent with forward_file or attachmentIds. An image, an animated GIF included, goes through share_image. Any other file (legacy .doc, .xls or .ppt, an executable, a name with no such extension), a file over its kind's cap and a file whose bytes are not the kind its name says are each refused with the reason named, and nothing is kept. Answers with the file's id, kind and size.`;

const inputSchema = {
  path: z.string().min(1).max(4096).describe('Where you saved it'),
};

export const shareFileTool = (ops: HubOps): ReturnType<typeof tool<typeof inputSchema>> =>
  tool('share_file', SHARE_FILE_DESCRIPTION, inputSchema, async ({ path }) => {
    try {
      const file = await ops.shareFile(path);
      return {
        ...toolText(
          `Shared ${file.path ?? path} (${file.kind}, ${file.bytes} bytes) with the owner. fileId: ${file.id} (copy it exactly if you pass it to dispatch_agent's attachmentIds or to forward_file)`,
        ),
        _meta: { [SHARED_FILE_META]: file.id },
      };
    } catch (error) {
      return refusedShare(path, error);
    }
  });
