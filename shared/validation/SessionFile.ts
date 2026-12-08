import * as v from 'valibot';

/*
 * Files in a session's chat: the PDFs, text files and Office documents the owner attaches to a
 * message, next to the images of SessionImage.ts (the image routes and this file's routes share one
 * upload mechanism). The agent reads them in the turn the message starts. Every route is under
 * /api/v1, needs the session owner's sign-in, and answers 404 for a file, an upload or a session
 * that is not the caller's. Owner uploads only: an agent cannot attach a file.
 *
 * Kinds, what is taken, and the cap on each (the byte caps are on the file as uploaded):
 *   pdf   `%PDF-` bytes that parse, are not encrypted, and have at most PDF_MAX_PAGES pages;
 *         PDF_MAX_BYTES. Goes to the model as a PDF document block.
 *   docx  a .docx; OFFICE_MAX_BYTES, and at most TEXT_MAX_BYTES of text once converted.
 *   xlsx  a .xlsx (every sheet, cached cell values, no formulas); same caps.
 *   pptx  a .pptx (slide text and speaker notes); same caps.
 *   text  UTF-8 text with a name ending in one of TEXT_FILE_EXTENSIONS; TEXT_MAX_BYTES.
 *   Office files are converted to text on the server when the upload completes and go to the model
 *   as text: their images, charts, comments and formulas are not in it. The original bytes are what
 *   the download returns. Legacy .doc, .xls and .ppt are not taken. The kind comes from the file's
 *   bytes, never from the name or the type announced: a name that says one kind over bytes of
 *   another is refused. A file over its cap is refused whole, never cut.
 *
 * A message carries at most ATTACHMENTS_PER_MESSAGE attachments, images and files together.
 *
 * A file goes up exactly as an image does, in chunks, so a dropped connection resumes from what the
 * server holds. The upload routes are the ones of SessionImage.ts, and the type decides which side
 * of them an upload is on:
 *
 * POST   /sessions/:id/uploads              body CreateUpload -> 201 { upload: Upload }, received 0.
 *                                           An announced `mime` that is an image type (IMAGE_MIMES)
 *                                           makes an image upload; any other makes a file upload,
 *                                           whose `mime` is only a hint (browsers name .md, .ts
 *                                           and .csv inconsistently, or not at all: '' is fine).
 *                                           400 with a sentence to show when the name is not one
 *                                           of the kinds above or the size is over its kind's cap.
 * GET    /uploads/:uploadId                 -> { upload: Upload }, or { file: SessionFile } once the
 *                                           upload has become a file.
 * PUT    /media/uploads/:uploadId/chunk?offset=N
 *                                           as for images (SessionImage.ts): { upload } while bytes
 *                                           are missing, { file: SessionFile } for the chunk that
 *                                           completes it. 400 with a sentence to show when the
 *                                           finished bytes are not a file of the kind the name
 *                                           says, are encrypted or too long (PDF), or convert to
 *                                           too much text: the upload is gone then.
 * DELETE /uploads/:uploadId                 -> 204: abandons an unfinished upload.
 * DELETE /files/:fileId                     -> 204: removes a file not yet sent (messageId null);
 *                                           409 once it rides in a message.
 * GET    /sessions/:id/files                -> SessionFileList: every file a message of the session
 *                                           carried, messages oldest first and each message's
 *                                           files in the order attached. A client reads it on load and
 *                                           after every reconnect, and adds `fileAdded` events
 *                                           (SessionEvent.ts) to it between reads.
 * GET    /media/files/:fileId               -> the original bytes. A pdf is served inline as
 *                                           application/pdf, and a text file inline as
 *                                           `text/plain; charset=utf-8` whatever its extension, so
 *                                           .html, .svg and .xml show as source and never render:
 *                                           a client opens both in a new tab. A docx, xlsx or pptx
 *                                           is served as an attachment, under its own `mime`. Every
 *                                           response carries Content-Disposition with the file's
 *                                           name (`filename*`, so a manual save keeps it), nosniff
 *                                           and a private, immutable cache header. Every kind but
 *                                           a pdf also carries Content-Security-Policy: sandbox;
 *                                           a pdf carries none, since Chrome's PDF viewer shows
 *                                           nothing for a PDF served under it (the viewer runs
 *                                           the document outside the hub's origin).
 *
 * A finished upload is a file with messageId null until a `send` frame names its id in `fileIds`
 * (Socket.ts); the message then holds it, `fileAdded` reports it with its messageId set, and the
 * transcript carries it on that message in `files` (Transcript.ts), in the order attached. Images
 * and files of one message are separate lists. The converted text is never in any payload.
 * A message may be files alone (`text` '').
 *
 * What the agent receives, in order: the images, the PDFs as document blocks, each other file as a
 * text block `<attachment name="…" kind="…">text</attachment>`, then the message's text. A
 * `</attachment` inside the text goes as `&lt;/attachment`, so a file cannot close its own block.
 */

export const FILE_KINDS = ['pdf', 'text', 'docx', 'xlsx', 'pptx'] as const;

export const PDF_MAX_BYTES = 20 * 1024 * 1024;
export const PDF_MAX_PAGES = 100;
export const OFFICE_MAX_BYTES = 20 * 1024 * 1024;
// A text file's size and the text an Office file may convert to: about 65k tokens.
export const TEXT_MAX_BYTES = 256 * 1024;
// The most any file can be: the upload tables' cap.
export const FILE_MAX_BYTES = Math.max(PDF_MAX_BYTES, OFFICE_MAX_BYTES);
export const ATTACHMENTS_PER_MESSAGE = 8;

// Text-family names taken, by the last extension, lowercase, with no dot.
export const TEXT_FILE_EXTENSIONS = [
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'jsonl',
  'yaml',
  'yml',
  'toml',
  'xml',
  'html',
  'css',
  'log',
  'ini',
  'sql',
  'sh',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'rb',
  'php',
  'swift',
  'lua',
  'vue',
  'svelte',
] as const;

export const FileKindSchema = v.picklist(FILE_KINDS);
export type FileKind = v.InferOutput<typeof FileKindSchema>;

// The type each kind is stored and downloaded under.
export const FILE_MIMES: Readonly<Record<FileKind, string>> = {
  pdf: 'application/pdf',
  text: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const FILE_MAX_BYTES_OF_KIND: Readonly<Record<FileKind, number>> = {
  pdf: PDF_MAX_BYTES,
  text: TEXT_MAX_BYTES,
  docx: OFFICE_MAX_BYTES,
  xlsx: OFFICE_MAX_BYTES,
  pptx: OFFICE_MAX_BYTES,
};

// The kind a file name asks to be taken as, by its last extension; null for a name that is none.
export const kindOfFileName = (name: string): FileKind | null => {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  if (extension === 'pdf' || extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    return extension;
  }
  return (TEXT_FILE_EXTENSIONS as ReadonlyArray<string>).includes(extension) ? 'text' : null;
};

export const SessionFileSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  sessionId: v.pipe(v.string(), v.uuid()),
  // the file's name as the user's browser gave it
  name: v.string(),
  kind: FileKindSchema,
  // the type the hub stores and serves it under (FILE_MIMES), not the one announced
  mime: v.string(),
  // the original file's size
  bytes: v.number(),
  // a PDF's page count; null for any other kind
  pages: v.nullable(v.number()),
  // the transcript message it rides in; null while it waits to be sent
  messageId: v.nullable(v.pipe(v.string(), v.uuid())),
  // ISO timestamp
  createdAt: v.string(),
});

export const SessionFileListSchema = v.object({ files: v.array(SessionFileSchema) });

export type SessionFile = v.InferOutput<typeof SessionFileSchema>;
export type SessionFileList = v.InferOutput<typeof SessionFileListSchema>;
