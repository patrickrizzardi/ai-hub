import type { FileKind } from '@shared/validation/SessionFile';
import { FILE_MIMES, TEXT_FILE_EXTENSIONS } from '@shared/validation/SessionFile';
import { IMAGE_MIMES } from '@shared/validation/SessionImage';

/*
 * What a file is called on screen: the extension stamped on its tile, the type in words on a sent
 * file's row, and whether a browser can show it. Pure; the kinds and extensions come from
 * shared/validation/SessionFile.ts, never a list of the client's own.
 */

/** The last extension of a name, lowercase, no dot; null for a name with none. */
export const extensionOf = (name: string): string | null => {
  const dot = name.lastIndexOf('.');
  return dot < 0 || dot === name.length - 1 ? null : name.slice(dot + 1).toLowerCase();
};

/** The longest stamp a tile has room for at its type size. */
const stampWidth = 5;

/** The extension in capitals for a type tile: "PDF", "CSV", "TS"; "FILE" for a name with none. */
export const stampOf = (name: string): string => {
  const extension = extensionOf(name);
  if (extension === null) {
    return 'FILE';
  }
  return (extension === 'markdown' ? 'md' : extension).toUpperCase().slice(0, stampWidth);
};

const textTypeWords: Readonly<Record<string, string>> = {
  txt: 'Text',
  md: 'Markdown',
  markdown: 'Markdown',
  csv: 'CSV',
  tsv: 'TSV',
  json: 'JSON',
  jsonl: 'JSON Lines',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  html: 'HTML',
  css: 'CSS',
  log: 'Log',
  ini: 'INI',
  sql: 'SQL',
  sh: 'Shell script',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  py: 'Python',
  go: 'Go',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  c: 'C',
  h: 'C header',
  cpp: 'C++',
  hpp: 'C++ header',
  cs: 'C#',
  rb: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  lua: 'Lua',
  vue: 'Vue',
  svelte: 'Svelte',
};

const officeTypeWords: Readonly<Record<'docx' | 'xlsx' | 'pptx', string>> = {
  docx: 'Word document',
  xlsx: 'Excel workbook',
  pptx: 'PowerPoint',
};

/** The type in words for a sent file's row: "PDF", "Word document", "TypeScript". */
export const typeWords = (file: { readonly name: string; readonly kind: FileKind }): string => {
  switch (file.kind) {
    case 'pdf':
      return 'PDF';
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return officeTypeWords[file.kind];
    case 'text':
      return textTypeWords[extensionOf(file.name) ?? ''] ?? 'Text';
    case 'video':
      return 'Video';
    case 'archive':
      return stampOf(file.name);
    default:
      return file.kind satisfies never;
  }
};

const shortOfficeWords: Readonly<Record<'docx' | 'xlsx', string>> = { docx: 'Word', xlsx: 'Excel' };

export const shortTypeWords = (file: { readonly name: string; readonly kind: FileKind }): string =>
  file.kind === 'docx' || file.kind === 'xlsx' ? shortOfficeWords[file.kind] : typeWords(file);

/**
 * Whether a browser shows the file in a tab (a PDF, and text served as text/plain) rather than
 * saving it: the row opens a new tab for these and downloads the Office kinds.
 */
export const opensInTab = (kind: FileKind): boolean => kind === 'pdf' || kind === 'text';

/**
 * The picker's `accept`: the image types, then every file extension the hub takes. A hint only:
 * the drop and the paste take anything, and the composer refuses what the hub would.
 */
export const attachAccept: string = [
  ...IMAGE_MIMES,
  FILE_MIMES.pdf,
  ...['docx', 'xlsx', 'pptx'].map((extension) => `.${extension}`),
  ...TEXT_FILE_EXTENSIONS.map((extension) => `.${extension}`),
].join(',');
