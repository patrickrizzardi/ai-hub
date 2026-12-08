import { strToU8, zipSync } from 'fflate';

/*
 * Files for the attachment tests, built from their parts so no binary is committed: a PDF of any
 * page count (optionally marked encrypted), and the smallest docx, xlsx and pptx the converters
 * (modules/files/convert.ts) read. Each is a Uint8Array.
 */

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DOC_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const contentTypesXml = (overrides: string): string =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`;

const zip = (parts: Readonly<Record<string, string>>): Uint8Array =>
  zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])));

const rels = (entries: ReadonlyArray<{ id: string; type: string; target: string }>): string =>
  `${XML}<Relationships xmlns="${RELS_NS}">${entries
    .map(
      ({ id, type, target }) =>
        `<Relationship Id="${id}" Type="${DOC_RELS}/${type}" Target="${target}"/>`,
    )
    .join('')}</Relationships>`;

export const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/*
 * A PDF of `pages` blank pages, the first showing `firstPageText`. `encrypted` adds a standard
 * security handler entry no password opens, which is what pdf.js reports as a password-protected
 * file.
 */
export const pdfBytes = (pages: number, options: { encrypted?: boolean } = {}): Uint8Array => {
  const objects: Array<string> = [];
  const pageIds = Array.from({ length: pages }, (_, at) => 4 + at);
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`,
  );
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (const id of pageIds) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${4 + pages + (id - 4)} 0 R >>`,
    );
  }
  for (const id of pageIds) {
    const stream = `BT /F1 12 Tf 20 100 Td (Page ${id - 3}) Tj ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  if (options.encrypted === true) {
    const hex = '00'.repeat(32);
    objects.push(`<< /Filter /Standard /V 1 /R 2 /O <${hex}> /U <${hex}> /P -4 >>`);
  }
  let body = '%PDF-1.4\n';
  const offsets: Array<number> = [];
  objects.forEach((object, at) => {
    offsets.push(body.length);
    body += `${at + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const encrypt =
    options.encrypted === true ? ` /Encrypt ${objects.length} 0 R /ID [<00><00>]` : '';
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encrypt} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return strToU8(body);
};

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// A docx: a heading, a paragraph, and a two-column table whose cells are `tableRows`.
export const docxBytes = (
  paragraph: string,
  tableRows: ReadonlyArray<ReadonlyArray<string>> = [],
): Uint8Array => {
  const cell = (text: string): string =>
    `<w:tc><w:p><w:r><w:t>${escapeXml(text)}</w:t></w:r></w:p></w:tc>`;
  const table =
    tableRows.length === 0
      ? ''
      : `<w:tbl>${tableRows.map((row) => `<w:tr>${row.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`;
  return zip({
    '[Content_Types].xml': contentTypesXml(
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    ),
    '_rels/.rels': rels([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]),
    'word/_rels/document.xml.rels': rels([]),
    'word/document.xml': `${XML}<w:document xmlns:w="${WORD_NS}"><w:body><w:p><w:r><w:t>${escapeXml(paragraph)}</w:t></w:r></w:p>${table}</w:body></w:document>`,
  });
};

// A workbook with each sheet's rows; a number or Date is a cell of that type, a string is text.
export const xlsxBytes = (
  sheets: ReadonlyArray<{
    name: string;
    rows: ReadonlyArray<ReadonlyArray<string | number | Date>>;
  }>,
): Uint8Array => {
  const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
  const cellXml = (value: string | number | Date, column: number, row: number): string => {
    const at = `${String.fromCodePoint(65 + column)}${row + 1}`;
    if (value instanceof Date) {
      return `<c r="${at}" s="1"><v>${(value.getTime() - EXCEL_EPOCH) / 86_400_000}</v></c>`;
    }
    if (typeof value === 'number') return `<c r="${at}"><v>${value}</v></c>`;
    return `<c r="${at}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
  };
  const parts: Record<string, string> = {
    '[Content_Types].xml': contentTypesXml(
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
        .map(
          (_, at) =>
            `<Override PartName="/xl/worksheets/sheet${at + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join(
          '',
        )}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`,
    ),
    '_rels/.rels': rels([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.xml' }]),
    'xl/workbook.xml': `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${DOC_RELS}"><sheets>${sheets
      .map(
        (sheet, at) =>
          `<sheet name="${escapeXml(sheet.name)}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`,
      )
      .join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([
      ...sheets.map((_, at) => ({
        id: `rId${at + 1}`,
        type: 'worksheet',
        target: `worksheets/sheet${at + 1}.xml`,
      })),
      { id: 'rIdStyles', type: 'styles', target: 'styles.xml' },
    ]),
    'xl/styles.xml': `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  };
  sheets.forEach((sheet, at) => {
    parts[`xl/worksheets/sheet${at + 1}.xml`] =
      `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet.rows
        .map(
          (row, rowAt) =>
            `<row r="${rowAt + 1}">${row.map((value, column) => cellXml(value, column, rowAt)).join('')}</row>`,
        )
        .join('')}</sheetData></worksheet>`;
  });
  return zip(parts);
};

const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PRESENTATION_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';

const shapeXml = (lines: ReadonlyArray<string>): string =>
  `<p:sp><p:txBody>${lines
    .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
    .join('')}</p:txBody></p:sp>`;

/*
 * A presentation. `slides` are in the order the presentation lists them, but their parts are
 * numbered the other way round (the first listed is slide2.xml), so the order is read from
 * presentation.xml and not from the file names. A slide's `notes` become its notes slide.
 */
export const pptxBytes = (
  slides: ReadonlyArray<{ lines: ReadonlyArray<string>; notes?: ReadonlyArray<string> }>,
): Uint8Array => {
  const partNumber = (at: number): number => slides.length - at;
  const parts: Record<string, string> = {
    '[Content_Types].xml': contentTypesXml(
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    ),
    '_rels/.rels': rels([{ id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' }]),
    'ppt/presentation.xml': `${XML}<p:presentation xmlns:p="${PRESENTATION_NS}" xmlns:r="${DOC_RELS}"><p:sldIdLst>${slides
      .map((_, at) => `<p:sldId id="${256 + at}" r:id="rId${at + 1}"/>`)
      .join('')}</p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(
      slides.map((_, at) => ({
        id: `rId${at + 1}`,
        type: 'slide',
        target: `slides/slide${partNumber(at)}.xml`,
      })),
    ),
  };
  slides.forEach(({ lines, notes }, at) => {
    const number = partNumber(at);
    const field = `<a:p><a:fld type="slidenum"><a:t>${number}</a:t></a:fld></a:p>`;
    parts[`ppt/slides/slide${number}.xml`] =
      `${XML}<p:sld xmlns:p="${PRESENTATION_NS}" xmlns:a="${DRAWING_NS}"><p:cSld><p:spTree>${shapeXml(lines)}<p:sp><p:txBody>${field}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    if (notes !== undefined) {
      parts[`ppt/slides/_rels/slide${number}.xml.rels`] = rels([
        { id: 'rId1', type: 'notesSlide', target: `../notesSlides/notesSlide${number}.xml` },
      ]);
      parts[`ppt/notesSlides/notesSlide${number}.xml`] =
        `${XML}<p:notes xmlns:p="${PRESENTATION_NS}" xmlns:a="${DRAWING_NS}"><p:cSld><p:spTree>${shapeXml(notes)}</p:spTree></p:cSld></p:notes>`;
    }
  });
  return zip(parts);
};
