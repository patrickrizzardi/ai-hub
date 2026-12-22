import { unzipSync } from 'fflate';
import { getDocumentProxy } from 'unpdf';
import {
  FILE_MAX_BYTES_OF_KIND,
  FILE_MIMES,
  PDF_MAX_PAGES,
  TEXT_FILE_EXTENSIONS,
  TEXT_MAX_BYTES,
  kindOfFileName,
} from '../../../shared/validation/SessionFile';
import type { AttachableFileKind, FileKind } from '../../../shared/validation/SessionFile';
import { ImageError } from '../images/errors';
import { docxToText, pptxToText, xlsxToText } from './convert';

/*
 * What a file's bytes really are, checked when its upload completes (images/store.ts): the kind
 * from the bytes, never from the name or the type announced, and the text the model will read.
 * The name only says which kind the owner means; bytes of another kind under that name are refused.
 * Every failure is an ImageError (invalid) whose message says why, to whoever sent the file.
 *
 *  pdf          `%PDF-` in the first KiB, then pdf.js must open it: a damaged or password-protected
 *               PDF, or one over PDF_MAX_PAGES pages, is refused, since the API refuses it on
 *               every later turn of the session that holds it. No text is kept: the model gets
 *               the PDF itself.
 *  docx/xlsx/   a zip (`PK\x03\x04`) holding the part that makes it that kind, and no other kind's
 *  pptx         (convert.ts); its text must be readable, not empty, and at most TEXT_MAX_BYTES.
 *  text         the name's extension is one of TEXT_FILE_EXTENSIONS, and the bytes are valid UTF-8
 *               with no NUL byte. A byte order mark is dropped.
 *
 * O(size) time and memory for every kind (a PDF is opened page count only, never rendered).
 */

export interface InspectedFile {
  kind: FileKind;
  // the type the file is stored and served under (FILE_MIMES)
  mime: string;
  pages: number | null;
  // what the model reads for every kind but pdf
  text: string | null;
  codec: string | null;
}

const KIND_WORDS: Readonly<Record<AttachableFileKind, string>> = {
  pdf: 'a PDF',
  text: 'a text file',
  docx: 'a Word (.docx) document',
  xlsx: 'an Excel (.xlsx) workbook',
  pptx: 'a PowerPoint (.pptx) presentation',
};

const UNSUPPORTED_NAME = `Only PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and text files can be attached. Text files end in .${TEXT_FILE_EXTENSIONS.slice(0, 8).join(', .')} and the like.`;

const EMPTY_FILE = 'This file is empty.';

const refuse = (message: string): ImageError => new ImageError(message, 'invalid');

const megabytes = (bytes: number): string => `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;

// The most a kind can be, as a sentence; used at announce time and when the bytes are in.
export const sizeRefusal = (kind: AttachableFileKind): string => {
  const cap = FILE_MAX_BYTES_OF_KIND[kind];
  return kind === 'text'
    ? `A text file can be at most ${cap / 1024} KB.`
    : `${KIND_WORDS[kind].replace(/^an? /, '')} can be at most ${megabytes(cap)}.`;
};

// The kind the name asks for, or the refusal that says what can be attached.
export const requestedKind = (name: string): AttachableFileKind => {
  const kind = kindOfFileName(name);
  if (kind === null) throw refuse(UNSUPPORTED_NAME);
  return kind;
};

const startsWith = (bytes: Uint8Array, head: ReadonlyArray<number>): boolean =>
  head.every((value, at) => bytes[at] === value);

const PDF_HEAD = [0x25, 0x50, 0x44, 0x46, 0x2d];
const ZIP_HEAD = [0x50, 0x4b, 0x03, 0x04];

const inspectPdf = async (bytes: Uint8Array): Promise<InspectedFile> => {
  const head = bytes.subarray(0, 1024);
  const at = head.findIndex((_, index) => startsWith(head.subarray(index), PDF_HEAD));
  if (at < 0) throw refuse('This file is not a PDF the hub can read.');
  // pdf.js takes ownership of the buffer it is given
  const document = await getDocumentProxy(new Uint8Array(bytes)).catch((error: unknown) => {
    if ((error as { name?: unknown }).name === 'PasswordException') {
      throw refuse('This PDF is password-protected. Remove the password and attach it again.');
    }
    throw refuse('This PDF is damaged: the hub could not read it.');
  });
  const pages = document.numPages;
  await document.loadingTask.destroy();
  if (pages > PDF_MAX_PAGES) {
    throw refuse(`${pages} pages. The limit is ${PDF_MAX_PAGES}.`);
  }
  return { kind: 'pdf', mime: FILE_MIMES.pdf, pages, text: null, codec: null };
};

// The Office kind a zip's parts make, or null when they make none or more than one.
const officeKindOf = (bytes: Uint8Array): AttachableFileKind | null => {
  const names = new Set<string>();
  unzipSync(bytes, {
    filter: ({ name }) => {
      names.add(name);
      return false;
    },
  });
  if (!names.has('[Content_Types].xml')) return null;
  const found = (
    [
      ['word/document.xml', 'docx'],
      ['xl/workbook.xml', 'xlsx'],
      ['ppt/presentation.xml', 'pptx'],
    ] as const
  ).flatMap(([part, kind]) => (names.has(part) ? [kind] : []));
  const [only] = found;
  return found.length === 1 && only !== undefined ? only : null;
};

// The kind of a zip, a refusal when it cannot be opened as a zip.
const zipKindOrRefusal = (
  bytes: Uint8Array,
  requested: AttachableFileKind,
): AttachableFileKind | null => {
  try {
    return officeKindOf(bytes);
  } catch {
    throw refuse(`This file is damaged: the hub could not open it as ${KIND_WORDS[requested]}.`);
  }
};

const convertOffice = async (
  kind: 'docx' | 'xlsx' | 'pptx',
  bytes: Uint8Array,
): Promise<string> => {
  try {
    if (kind === 'docx') return await docxToText(bytes);
    if (kind === 'xlsx') return await xlsxToText(bytes);
    return pptxToText(bytes);
  } catch {
    throw refuse(`This file is damaged: the hub could not read ${KIND_WORDS[kind]} from it.`);
  }
};

const inspectOffice = async (
  requested: 'docx' | 'xlsx' | 'pptx',
  bytes: Uint8Array,
): Promise<InspectedFile> => {
  if (!startsWith(bytes, ZIP_HEAD)) {
    throw refuse(
      `This file is not ${KIND_WORDS[requested]}. Older .doc, .xls and .ppt files are not taken.`,
    );
  }
  if (zipKindOrRefusal(bytes, requested) !== requested) {
    throw refuse(`This file is not ${KIND_WORDS[requested]}.`);
  }
  // an xlsx writes a NUL as `_x0000_`, which the reader decodes, and a text column cannot hold one
  const text = (await convertOffice(requested, bytes)).replaceAll('\u0000', '');
  if (text.trim() === '') {
    throw refuse(
      `This ${requested} has no text the agent could read (images and charts are not read).`,
    );
  }
  const size = Buffer.byteLength(text);
  if (size > TEXT_MAX_BYTES) {
    throw refuse(`Too much text. The limit is ${TEXT_MAX_BYTES / 1024} KB.`);
  }
  return { kind: requested, mime: FILE_MIMES[requested], pages: null, text, codec: null };
};

const decodeUtf8 = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw refuse('This file is not UTF-8 text.');
  }
};

const inspectText = (bytes: Uint8Array): InspectedFile => {
  if (bytes.includes(0)) throw refuse('This file is not text: it holds binary data.');
  return {
    kind: 'text',
    mime: FILE_MIMES.text,
    pages: null,
    text: decodeUtf8(bytes),
    codec: null,
  };
};

/*
 * The kind, type, page count and text of a finished upload's bytes, or an ImageError (invalid)
 * that says why not. `name` is the file's name as announced.
 */
export const inspectFile = async (name: string, bytes: Uint8Array): Promise<InspectedFile> => {
  const requested = requestedKind(name);
  if (bytes.length === 0) throw refuse(EMPTY_FILE);
  if (bytes.length > FILE_MAX_BYTES_OF_KIND[requested]) throw refuse(sizeRefusal(requested));
  if (requested === 'pdf') return inspectPdf(bytes);
  if (requested === 'text') return inspectText(bytes);
  return inspectOffice(requested, bytes);
};
