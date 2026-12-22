import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { TEXT_MAX_BYTES } from '../../shared/validation/SessionFile';
import type { AttachableFileKind } from '../../shared/validation/SessionFile';
import { inspectFile, requestedKind } from '../modules/files/sniff';
import { docxBytes, pdfBytes, pptxBytes, xlsxBytes } from './fileFixtures';

/*
 * What a file's bytes really are (modules/files/sniff.ts and convert.ts). High tier (untrusted
 * input; parsers): a wrong kind let through would send the model something it cannot read, and a
 * PDF the API rejects would fail every later turn of the session that holds it.
 */

const refusal = async (name: string, bytes: Uint8Array): Promise<string> =>
  inspectFile(name, bytes).then(
    () => 'accepted',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const text = (value: string): Uint8Array => strToU8(value);

describe('the kind a name asks for', () => {
  // Bug caught: a name outside the list reaching the byte checks, or a source file refused.
  test.each<[string, AttachableFileKind]>([
    ['a.pdf', 'pdf'],
    ['A.PDF', 'pdf'],
    ['notes.md', 'text'],
    ['main.rs', 'text'],
    ['table.csv', 'text'],
    ['a.docx', 'docx'],
    ['a.xlsx', 'xlsx'],
    ['a.pptx', 'pptx'],
  ])('%s is %s', (name, kind) => {
    expect(requestedKind(name)).toBe(kind);
  });

  // Bug caught: legacy Office files and executables accepted by name.
  test.each(['a.doc', 'a.xls', 'a.ppt', 'a.exe', 'noextension', 'a.zip'])(
    '%s is refused',
    (name) => {
      expect(() => requestedKind(name)).toThrow('Only PDF, Word');
    },
  );
});

describe('text files', () => {
  // Bug caught: a UTF-8 byte order mark reaching the model as text, or the text altered.
  test('are decoded, with a byte order mark dropped', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...text('a,b\n1,2\n')]);
    expect(await inspectFile('t.csv', bytes)).toEqual({
      kind: 'text',
      mime: 'text/plain',
      pages: null,
      text: 'a,b\n1,2\n',
      codec: null,
    });
  });

  // Bug caught: bytes that are not UTF-8 text stored and sent as garbled text.
  test('with invalid UTF-8 are refused', async () => {
    expect(await refusal('t.txt', new Uint8Array([0x61, 0xff, 0xfe, 0x62]))).toBe(
      'This file is not UTF-8 text.',
    );
  });

  // Bug caught: a binary file renamed .txt accepted.
  test('with a NUL byte are refused', async () => {
    expect(await refusal('t.txt', new Uint8Array([0x61, 0, 0x62]))).toContain('binary data');
  });

  // Bug caught: an empty file accepted, or the cap off by one at the edge.
  test('are held to 1 byte through 256 KiB', async () => {
    expect(await refusal('t.txt', new Uint8Array())).toBe('This file is empty.');
    expect(await refusal('t.txt', new Uint8Array(TEXT_MAX_BYTES).fill(0x61))).toBe('accepted');
    expect(await refusal('t.txt', new Uint8Array(TEXT_MAX_BYTES + 1).fill(0x61))).toBe(
      'A text file can be at most 256 KB.',
    );
  });
});

describe('PDFs', () => {
  // Bug caught: a PDF the model cannot read stored without its page count.
  test('are opened and their pages counted, with no text kept', async () => {
    expect(await inspectFile('a.pdf', pdfBytes(3))).toEqual({
      kind: 'pdf',
      mime: 'application/pdf',
      pages: 3,
      text: null,
      codec: null,
    });
  });

  // Bug caught: the page cap off by one, which fails the API on every later turn.
  test('may have 100 pages and no more', async () => {
    expect((await inspectFile('a.pdf', pdfBytes(100))).pages).toBe(100);
    expect(await refusal('a.pdf', pdfBytes(101))).toBe('101 pages. The limit is 100.');
  });

  // Bug caught: other bytes under a .pdf name accepted and sent as a document block.
  test('without a PDF header are refused', async () => {
    expect(await refusal('a.pdf', text('hello, not a pdf'))).toBe(
      'This file is not a PDF the hub can read.',
    );
  });

  // Bug caught: a damaged PDF accepted, then rejected by the API on every turn.
  test('that are cut off are refused as damaged', async () => {
    expect(await refusal('a.pdf', pdfBytes(3).slice(0, 120))).toBe(
      'This PDF is damaged: the hub could not read it.',
    );
  });

  // Bug caught: a password-protected PDF accepted, which the API refuses.
  test('with a password are refused', async () => {
    expect(await refusal('a.pdf', pdfBytes(1, { encrypted: true }))).toContain(
      'password-protected',
    );
  });

  // Bug caught: pdf.js detaching the buffer the caller still stores.
  test('leave the caller bytes intact', async () => {
    const bytes = pdfBytes(2);
    await inspectFile('a.pdf', bytes);
    expect(bytes.length).toBeGreaterThan(0);
  });
});

describe('Office files', () => {
  // Bug caught: a docx table reaching the model as run-together words.
  test('docx: a paragraph and a table become Markdown', async () => {
    const found = await inspectFile(
      'a.docx',
      docxBytes('Quarterly report', [
        ['Name', 'Total'],
        ['Ann | Bo', '12'],
      ]),
    );
    expect(found.kind).toBe('docx');
    expect(found.pages).toBeNull();
    expect(found.text).toContain('Quarterly report');
    expect(found.text).toContain('| Name | Total |\n| --- | --- |\n| Ann \\| Bo | 12 |');
  });

  // Bug caught: dates shown as serial numbers, a pipe in a cell breaking its table, a sheet lost.
  test('xlsx: every sheet is a table, dates are dates and a pipe is escaped', async () => {
    const found = await inspectFile(
      'a.xlsx',
      xlsxBytes([
        {
          name: 'Sales',
          rows: [
            ['Day', 'Note', 'Amount'],
            [new Date(Date.UTC(2026, 11, 8)), 'a | b', 42],
          ],
        },
        { name: 'Second', rows: [['only']] },
      ]),
    );
    expect(found.text).toBe(
      [
        '## Sheet: Sales',
        '',
        '| Day | Note | Amount |',
        '| --- | --- | --- |',
        '| 2026-12-08 | a \\| b | 42 |',
        '',
        '## Sheet: Second',
        '',
        '| only |',
        '| --- |',
      ].join('\n'),
    );
  });

  // Bug caught: a cell holding an escaped NUL (`_x0000_`) decoded to a NUL that the text column
  // refuses, so the upload's finish failed on insert and the upload stayed stuck.
  test('xlsx: an escaped NUL in a cell is dropped, not kept', async () => {
    const found = await inspectFile(
      'a.xlsx',
      xlsxBytes([{ name: 'Sheet', rows: [['a_x0000_b']] }]),
    );
    expect(found.text).toContain('| ab |');
    expect(found.text).not.toContain('\u0000');
  });

  // Bug caught: slides in file-name order instead of the presentation's, notes lost, or a slide
  // number field read as the slide's text.
  test('pptx: slides follow the presentation, notes follow their slide, fields are left out', async () => {
    const found = await inspectFile(
      'a.pptx',
      pptxBytes([
        { lines: ['First title', 'first point'], notes: ['say hello'] },
        { lines: ['Second title'] },
      ]),
    );
    expect(found.text).toBe(
      [
        '## Slide 1',
        'First title',
        'first point',
        '',
        'Notes:',
        'say hello',
        '',
        '## Slide 2',
        'Second title',
      ].join('\n'),
    );
  });

  // Bug caught: another kind's bytes under an Office name accepted.
  test('under another kind or none are refused', async () => {
    const docx = docxBytes('x');
    expect(await refusal('a.xlsx', docx)).toBe('This file is not an Excel (.xlsx) workbook.');
    expect(await refusal('a.pptx', docx)).toBe(
      'This file is not a PowerPoint (.pptx) presentation.',
    );
    expect(await refusal('a.docx', zipSync({ 'a.txt': text('hi') }))).toBe(
      'This file is not a Word (.docx) document.',
    );
  });

  // Bug caught: a legacy .doc (an OLE file, not a zip) or any non-zip accepted as docx.
  test('that are not zips are refused, naming the legacy formats', async () => {
    const legacy = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    expect(await refusal('a.docx', legacy)).toContain(
      'Older .doc, .xls and .ppt files are not taken.',
    );
  });

  // Bug caught: a truncated zip surfacing as an unreadable server error.
  test('with a damaged zip are refused as damaged', async () => {
    expect(await refusal('a.docx', docxBytes('x').slice(0, 40))).toContain('This file is damaged');
  });

  // Bug caught: a document with nothing to read stored, so the model is sent an empty block.
  test('with no text are refused', async () => {
    expect(await refusal('a.docx', docxBytes(' '))).toContain('has no text the agent could read');
  });

  // Bug caught: converted text over the cap truncated or stored (the table cell would break the DB).
  test('whose text is over 256 KiB are refused, never cut', async () => {
    const message = await refusal('a.docx', docxBytes('word '.repeat(60_000)));
    expect(message).toBe('Too much text. The limit is 256 KB.');
  });
});
