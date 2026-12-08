import { strFromU8, unzipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
import mammoth from 'mammoth';
import readExcelFile from 'read-excel-file/node';
import TurndownService from 'turndown';

/*
 * Office files to the text the model reads (the kind of a file is decided before this runs, in
 * sniff.ts, so each function here gets bytes that are a zip of the right kind). What is kept is
 * words and tables: no images, charts, comments, tracked changes or formulas. xlsx cells are the
 * values Excel last saved, so a formula shows its result.
 *
 *  docx  mammoth reads the document to HTML (images are never read), turndown makes Markdown of
 *        it, and a table becomes a Markdown table whose first row is its header.
 *  xlsx  every sheet as `## Sheet: name` and a Markdown table, first row as the header.
 *  pptx  every slide in the order the presentation lists them, as `## Slide N`, its paragraphs
 *        and, under `Notes:`, its speaker notes. Slide-number and date fields are left out.
 *
 * Time and memory are O(size of the file) for each; a failure to read the file is thrown as is and
 * sniff.ts turns it into a refusal.
 */

const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DOC_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// The little of the DOM that turndown's table node and xmldom's documents are read through; the
// server has no DOM library types.
interface TableCell {
  textContent: string | null;
}
interface TableRow {
  children: ArrayLike<TableCell>;
}
interface TableNode {
  querySelectorAll: (selector: string) => ArrayLike<TableRow>;
}
interface XmlList {
  length: number;
  item: (at: number) => XmlNode | null;
}
interface XmlNode {
  localName: string;
  textContent: string | null;
  parentNode: XmlNode | null;
  getAttribute: (name: string) => string | null;
  getAttributeNS: (namespace: string, name: string) => string | null;
  getElementsByTagNameNS: (namespace: string, name: string) => XmlList;
}

const cellText = (text: string): string =>
  text
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replaceAll('|', String.raw`\|`);

// A Markdown table of rows of cell texts: the first row is the header, short rows are padded.
const markdownTable = (rows: ReadonlyArray<ReadonlyArray<string>>): string => {
  const width = Math.max(1, ...rows.map((row) => row.length));
  const line = (row: ReadonlyArray<string>): string =>
    `| ${Array.from({ length: width }, (_, column) => row[column] ?? '').join(' | ')} |`;
  const [header = [], ...body] = rows;
  return [line(header), line(Array.from({ length: width }, () => '---')), ...body.map(line)].join(
    '\n',
  );
};

export const docxToText = async (bytes: Uint8Array): Promise<string> => {
  const { value: html } = await mammoth.convertToHtml(
    { buffer: Buffer.from(bytes) },
    // an image is dropped, so its bytes are never read
    { convertImage: mammoth.images.imgElement(async () => Promise.resolve({ src: '' })) },
  );
  const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-' });
  turndown.addRule('images', { filter: 'img', replacement: () => '' });
  turndown.addRule('tables', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from((node as unknown as TableNode).querySelectorAll('tr')).map((row) =>
        Array.from(row.children).map((cell) => cellText(cell.textContent ?? '')),
      );
      return `\n\n${markdownTable(rows)}\n\n`;
    },
  });
  return turndown.turndown(html).trim();
};

const cellValue = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return cellText(typeof value === 'string' ? value : JSON.stringify(value));
};

export const xlsxToText = async (bytes: Uint8Array): Promise<string> => {
  const sheets = await readExcelFile(Buffer.from(bytes));
  return sheets
    .map(({ sheet, data }) => {
      const rows = data.map((row) => row.map(cellValue));
      return `## Sheet: ${sheet}\n\n${rows.length === 0 ? '(empty)' : markdownTable(rows)}`;
    })
    .join('\n\n');
};

const parseXml = (bytes: Uint8Array): XmlNode =>
  new DOMParser().parseFromString(strFromU8(bytes), 'text/xml') as unknown as XmlNode;

// The text of every paragraph of a drawing part, a line each, leaving out field text (a slide
// number or a date).
const paragraphsOf = (xml: Uint8Array): Array<string> => {
  const paragraphs = parseXml(xml).getElementsByTagNameNS(DRAWING, 'p');
  return Array.from({ length: paragraphs.length }, (_, at) => paragraphs.item(at)).flatMap(
    (paragraph) => {
      if (paragraph === null) return [];
      const runs = paragraph.getElementsByTagNameNS(DRAWING, 't');
      const text = Array.from({ length: runs.length }, (_, at) => runs.item(at))
        .filter((run) => run?.parentNode?.localName !== 'fld')
        .map((run) => run?.textContent ?? '')
        .join('')
        .trim();
      return text === '' ? [] : [text];
    },
  );
};

// relationship id -> target, type of one rels part.
const relationshipsOf = (xml: Uint8Array): Array<{ id: string; target: string; type: string }> => {
  const found = parseXml(xml).getElementsByTagNameNS(RELATIONSHIPS, 'Relationship');
  return Array.from({ length: found.length }, (_, at) => found.item(at)).flatMap((relationship) =>
    relationship === null
      ? []
      : [
          {
            id: relationship.getAttribute('Id') ?? '',
            target: relationship.getAttribute('Target') ?? '',
            type: relationship.getAttribute('Type') ?? '',
          },
        ],
  );
};

// A relationship target as a path inside the zip, relative to the part that names it.
const resolvePath = (from: string, target: string): string => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const step of target.split('/')) {
    if (step === '..') parts.pop();
    else if (step !== '.') parts.push(step);
  }
  return parts.join('/');
};

const relsPathOf = (part: string): string => {
  const slash = part.lastIndexOf('/');
  return `${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`;
};

export const pptxToText = (bytes: Uint8Array): string => {
  const parts = unzipSync(bytes, {
    filter: ({ name }) =>
      name === 'ppt/presentation.xml' ||
      name === 'ppt/_rels/presentation.xml.rels' ||
      /^ppt\/(slides|notesSlides)\/(_rels\/)?[^/]+\.xml(\.rels)?$/.test(name),
  });
  const presentation = parts['ppt/presentation.xml'];
  const presentationRels = parts['ppt/_rels/presentation.xml.rels'];
  if (presentation === undefined || presentationRels === undefined) {
    throw new Error('The presentation has no slide list');
  }
  const targets = new Map(relationshipsOf(presentationRels).map((rel) => [rel.id, rel.target]));
  const listed = parseXml(presentation).getElementsByTagNameNS(PRESENTATION, 'sldId');
  const slides = Array.from({ length: listed.length }, (_, at) => listed.item(at)).flatMap(
    (slide) => {
      const target = targets.get(slide?.getAttributeNS(DOC_RELATIONSHIPS, 'id') ?? '');
      return target === undefined ? [] : [resolvePath('ppt/presentation.xml', target)];
    },
  );
  return slides
    .map((path, at) => {
      const slideXml = parts[path];
      const lines = slideXml === undefined ? [] : paragraphsOf(slideXml);
      const rels = parts[relsPathOf(path)];
      const notesTarget =
        rels === undefined
          ? undefined
          : relationshipsOf(rels).find((rel) => rel.type.endsWith('/notesSlide'))?.target;
      const notesXml =
        notesTarget === undefined ? undefined : parts[resolvePath(path, notesTarget)];
      const notes = notesXml === undefined ? [] : paragraphsOf(notesXml);
      return [
        `## Slide ${at + 1}`,
        ...lines,
        ...(notes.length === 0 ? [] : ['', 'Notes:', ...notes]),
      ].join('\n');
    })
    .join('\n\n');
};
