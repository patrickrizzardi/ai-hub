import * as v from 'valibot';

/*
 * Files in a session's chat: the PDFs, text files and Office documents the owner attaches to a
 * message, next to the images of SessionImage.ts (the image routes and this file's routes share one
 * upload mechanism). The agent reads them in the turn the message starts. Every route is under
 * /api/v1, needs the session owner's sign-in, and answers 404 for a file, an upload or a session
 * that is not the caller's. The owner attaches files to a message; an agent can only show one in
 * its own chat (share_file) or pass one on (forward_file, dispatch_agent's attachmentIds), below.
 *
 * Kinds, what is taken, and the cap on each (the byte caps are on the file as uploaded):
 *   pdf   `%PDF-` bytes that parse, are not encrypted, and have at most PDF_MAX_PAGES pages;
 *         PDF_MAX_BYTES. Goes to the model as a PDF document block.
 *   docx  a .docx; OFFICE_MAX_BYTES, and at most TEXT_MAX_BYTES of text once converted.
 *   xlsx  a .xlsx (every sheet, cached cell values, no formulas); same caps.
 *   pptx  a .pptx (slide text and speaker notes); same caps.
 *   text  UTF-8 text with a name ending in one of TEXT_FILE_EXTENSIONS; TEXT_MAX_BYTES.
 * and two kinds only an agent's share_file takes, for the owner to watch or save (the model reads
 * neither, so neither has text or pages, and neither can be attached, forwarded or passed on):
 *   video    an MP4, QuickTime or WebM movie (names in VIDEO_MIMES) whose bytes are one: an `ftyp`
 *            box and a `moov` box, or an EBML header whose DocType is webm; VIDEO_MAX_BYTES (50
 *            MiB: the video is kept whole in the database and read into the hub's memory when
 *            shared, so the cap is what a few copies of it at once cost). `mime` is the type the
 *            bytes show (video/mp4, video/quicktime, video/webm), whatever the name says. `codec`
 *            is its first video track's family ('h264', 'hevc', 'vp8', 'vp9', 'av1'), null when
 *            that cannot be read: a client that cannot play it says "can't play <name> (<codec>)".
 *   archive  a zip, tar, gz, tgz, bz2, xz or 7z (ARCHIVE_MIMES) with that format's magic bytes;
 *            ARCHIVE_MAX_BYTES (20 MiB). Nothing inside is read.
 * An image, an animated GIF included, is never a file: it goes through share_image (SessionImage.ts),
 * which stores a GIF as it came (every frame) and serves it as image/gif, so an <img> animates it.
 *   Office files are converted to text on the server when the upload completes and go to the model
 *   as text: their images, charts, comments and formulas are not in it. The original bytes are what
 *   the download returns. Legacy .doc, .xls and .ppt are not taken. The kind comes from the file's
 *   bytes, never from the name or the type announced: a name that says one kind over bytes of
 *   another is refused. A file over its cap is refused whole, never cut.
 *
 * A message carries at most ATTACHMENTS_PER_MESSAGE attachments, images and files together.
 *
 * Where a file comes from (`source`), as for an image (SessionImage.ts):
 *   user     the owner's upload, above.
 *   agent    a file the session's agent shared with share_file, copied out of its working folder, its
 *            sandbox /tmp or HOME or its tool-results folder when it called. It goes through the
 *            same kind, size and conversion checks as an upload, so it is a pdf, text, docx, xlsx or
 *            pptx file of the same caps, or a video or archive (above). It rides in no message: its messageId is always null, it
 *            is in the GET /sessions/:id/files list (below), no `send` frame can take it, the
 *            sweep leaves it, and DELETE /files/:fileId answers 409 for it. A client shows it
 *            where the agent put it: as a `file` entry of the transcript right after the result of
 *            its share_file call (Transcript.ts), and live as a `fileAdded` event
 *            (SessionEvent.ts) whose file has source `agent`. A client that fills a message's
 *            files from the list or from `fileAdded` matches by messageId, so it never puts an
 *            agent's file (messageId null) in a message. GET /media/files/:fileId serves it like
 *            any other file.
 *   forward  a file passed to this session by another session's agent (forward_file, or
 *            dispatch_agent's attachmentIds): its own copy of the bytes, riding in the hub message
 *            that carried it like an upload does (messageId set, in the list, `files` of that
 *            message). forwardedBySessionId and forwardedByAgentName name the sender; they survive
 *            the sender's session being deleted, and forwardedFromFileId goes null then.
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
 *                                           or its hand-off chain carried (source `user` or
 *                                           `forward`, messageId set), and every file an agent of
 *                                           any session of the chain shared (source `agent`,
 *                                           messageId null, videos included), oldest first: a
 *                                           message's files together, in the order attached, at
 *                                           the message's earliest file; an agent's file at its own
 *                                           time. `sessionId` is the session whose agent shared it
 *                                           (or the one that received a forward), as for an image.
 *                                           An upload not sent yet is not in it. A client reads it
 *                                           on load and after every reconnect, and adds
 *                                           `fileAdded` events (SessionEvent.ts) to it between
 *                                           reads, agent's files included.
 * GET    /media/files/:fileId               -> the original bytes, for the file's owner; 404 for any
 *                                           other user. What a browser may do with it is the file's
 *                                           kind, never its name or an announced type:
 *                                             pdf     inline, application/pdf, opened in a new tab
 *                                                     or embedded; no Content-Security-Policy,
 *                                                     since Chrome's PDF viewer shows nothing for
 *                                                     a PDF served under it (the viewer runs the
 *                                                     document outside the hub's origin).
 *                                             video   inline, under its own video type; plays in
 *                                                     <video src>; a page opened by its URL
 *                                                     shows nothing it could run.
 *                                             text    inline as `text/plain; charset=utf-8`
 *                                                     whatever its extension, so .html, .svg and
 *                                                     .xml show as source and never render.
 *                                             docx, xlsx, pptx, archive
 *                                                     attachment, under its own `mime`: saved,
 *                                                     never shown.
 *                                           Every response carries Content-Disposition with the
 *                                           file's name (`filename*`, so a manual save keeps
 *                                           it), `X-Content-Type-Options: nosniff`, a private,
 *                                           immutable cache header and, but for a pdf,
 *                                           `Content-Security-Policy: sandbox`. A pdf and a video
 *                                           answer `Accept-Ranges: bytes` and honor `Range`
 *                                           (206 with Content-Range; a single range, `bytes=a-b`,
 *                                           `bytes=a-` or `bytes=-n`; 416, naming the size in Content-Range,
 *                                           past the end): a browser needs it to seek in a video
 *                                           and Safari to play one. A video is streamed in 2 MiB
 *                                           slices read from the database, never held whole; any
 *                                           other kind ignores `Range` and answers 200 whole.
 *                                           A client saves rather than shows a file with
 *                                           `<a download>`, which a same-origin link honors for
 *                                           every kind.
 *
 * What a client reads to draw a shared file (the `file` transcript entry and the live `fileAdded`
 * event carry the same SessionFile): `kind` says how (video: a player; pdf: the preview card, opened
 * in a tab; any other: the download row, with archive's label from the name's extension), `name`,
 * `bytes` and `pages` the caption ("PDF · 3 pages · 1.2 MB"), `codec` the video's. A file that is no
 * longer stored answers 404 on its route: that is the "No longer in the hub" state. A file the hub
 * refused is not a file at all: the share_file call's result is an error whose text is
 * `Share refused: <name> · <reason>` (claude/tools/shareRefusal.ts), and the client draws the
 * refusal block where the item would have been from the result of a share_file or share_image
 * call that is not ok: `<name>` is the file name the agent gave, `<reason>` the rest, which for a
 * file over its cap is `<size>. The limit is <limit>.` ("14.2 MB. The limit is 10 MB.") and for a
 * PDF over its pages `<N> pages. The limit is 100.`. A size is in KB below a megabyte and MB above,
 * rounded up, so a file over its limit never reads equal to it.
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

export const ATTACHABLE_FILE_KINDS = ['pdf', 'text', 'docx', 'xlsx', 'pptx'] as const;
const SHARE_ONLY_FILE_KINDS = ['video', 'archive'] as const;
export const FILE_KINDS = [...ATTACHABLE_FILE_KINDS, ...SHARE_ONLY_FILE_KINDS] as const;

export const PDF_MAX_BYTES = 20 * 1024 * 1024;
export const PDF_MAX_PAGES = 100;
export const OFFICE_MAX_BYTES = 20 * 1024 * 1024;
// A text file's size and the text an Office file may convert to: about 65k tokens.
export const TEXT_MAX_BYTES = 256 * 1024;
const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const ARCHIVE_MAX_BYTES = 20 * 1024 * 1024;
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
export type AttachableFileKind = (typeof ATTACHABLE_FILE_KINDS)[number];

export const FILE_MIMES: Readonly<Record<AttachableFileKind, string>> = {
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
  video: VIDEO_MAX_BYTES,
  archive: ARCHIVE_MAX_BYTES,
};

export const VIDEO_MIMES = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
} as const;

export const ARCHIVE_MIMES = {
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  bz2: 'application/x-bzip2',
  xz: 'application/x-xz',
  '7z': 'application/x-7z-compressed',
} as const;

const extensionOfName = (name: string): string | null => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? null : name.slice(dot + 1).toLowerCase();
};

export const kindOfFileName = (name: string): AttachableFileKind | null => {
  const extension = extensionOfName(name);
  if (extension === null) return null;
  if (extension === 'pdf' || extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    return extension;
  }
  return (TEXT_FILE_EXTENSIONS as ReadonlyArray<string>).includes(extension) ? 'text' : null;
};

export const sharedKindOfFileName = (name: string): FileKind | null => {
  const extension = extensionOfName(name);
  if (extension !== null && Object.hasOwn(VIDEO_MIMES, extension)) return 'video';
  if (extension !== null && Object.hasOwn(ARCHIVE_MIMES, extension)) return 'archive';
  return kindOfFileName(name);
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
  codec: v.nullable(v.string()),
  // `user`, `agent` or `forward`: see the header
  source: v.picklist(['user', 'agent', 'forward']),
  // where the agent saved a file it shared, as the agent names it: relative to its working
  // directory, or absolute in its sandbox /tmp or HOME; null for any other source. `name` is the
  // file name of this path for an agent's file.
  path: v.nullable(v.string()),
  // the transcript message it rides in; null while it waits to be sent, and for an agent's file
  messageId: v.nullable(v.pipe(v.string(), v.uuid())),
  // A forward only, null for any other file. The sender's session and agent name are text kept
  // with the file, so the tag survives the sender's session being deleted; the original file is
  // null once that one is deleted.
  forwardedFromFileId: v.nullable(v.pipe(v.string(), v.uuid())),
  forwardedBySessionId: v.nullable(v.string()),
  forwardedByAgentName: v.nullable(v.string()),
  // ISO timestamp
  createdAt: v.string(),
});

export const SessionFileListSchema = v.object({ files: v.array(SessionFileSchema) });

export type SessionFile = v.InferOutput<typeof SessionFileSchema>;
export type SessionFileList = v.InferOutput<typeof SessionFileListSchema>;
