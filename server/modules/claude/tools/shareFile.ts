import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ATTACHMENTS_PER_MESSAGE,
  FILE_MAX_BYTES,
  FILE_MAX_BYTES_OF_KIND,
  PDF_MAX_PAGES,
  TEXT_FILE_EXTENSIONS,
} from '../../../../shared/validation/SessionFile';
import { SHARED_FILE_META } from '../toolEvents';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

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

export const SHARE_FILE_DESCRIPTION = `Show the owner a file you made, such as a report or a PDF, in this session's chat, right under this call, and get an id you can pass on. Every agent has this tool, a consultant excepted. Save the file first in a folder the hub reads: your working directory (a worktree or scratch folder you can write; a project's shared folder is read-only, so you cannot save there, though you can share a file already in it), or your own /tmp or HOME folder. A file an MCP tool returned to you, which your runtime saves under your own run's \`tool-results\` folder (\`<resume dir>/projects/<workspace>/<session>/tool-results/\`, the path your runtime names, under /tmp/claude-resume-…), is shared as it is; no other file of that resume folder, and no other run's, is read. Then give its path: relative to your working directory, or absolute (/tmp/report.pdf, a path under your HOME, or the tool-results path). Anything that resolves outside those folders, a symlink included, a path that names no file, a folder, or a file that is not a regular file is refused, and so is any call while your session has no working directory to read from. The hub takes the same files the owner can attach, and checks them the same way, by their bytes, not their name: a PDF (at most ${FILE_MAX_BYTES_OF_KIND.pdf / MIB} MB and ${PDF_MAX_PAGES} pages, not password-protected), a Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file (at most ${FILE_MAX_BYTES_OF_KIND.docx / MIB} MB, with text a reader can read, and at most ${FILE_MAX_BYTES_OF_KIND.text / KILOBYTE} KB of it once converted: images, charts, comments and formulas are not kept in the text), or a UTF-8 text file (at most ${FILE_MAX_BYTES_OF_KIND.text / KILOBYTE} KB, no binary data) whose name ends in .${TEXT_FILE_EXTENSIONS.slice(0, 8).join(', .')} or another common text extension such as source code. Any other file (an image: use share_image; a zip, a video, legacy .doc, .xls or .ppt, a name with no such extension), a file over the size cap (${FILE_MAX_BYTES / MIB} MB, or the smaller cap of its kind) and a file whose bytes are not the kind its name says are each refused with the reason named, and nothing is kept. The hub copies the file when you call, so changing or deleting it afterwards changes nothing shown; your /tmp and HOME are removed when your run ends, so share from them before you finish. It answers at once with the file's id, its kind and its size, after the owner's chat already shows it. A shared file cannot be deleted through the API; deleting the session removes it. To pass a file you shared on, give its id to dispatch_agent's attachmentIds (at most ${ATTACHMENTS_PER_MESSAGE}), or to forward_file to send it to the agent that dispatched you or to the owner's main chat. The tool takes no caption: say what the file is in your reply.`;

const inputSchema = {
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe(
      'The file, 1 to 4096 characters: relative to your working directory (out/report.pdf), or absolute inside it, your /tmp (/tmp/report.pdf), your HOME, or the tool-results folder of your own run. Its name must end in the extension of its kind (.pdf, .docx, .xlsx, .pptx or a text extension)',
    ),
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
      return failure('Share refused', error);
    }
  });
