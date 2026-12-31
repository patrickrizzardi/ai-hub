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
  test.each<[string, AttachableFileKind]>([
    ['a.pdf', 'pdf'],
    ['A.PDF', 'pdf'],
    ['notes.md', 'text'],
    ['main.rs', 'text'],
    ['table.csv', 'text'],
    ['a.docx', 'docx'],
    ['a.xlsx', 'xlsx'],
    ['a.pptx', 'pptx'],
  ])(
    'High: %s is %s (bug: a name outside the list reaching the byte checks, or a source file refused)',
    (name, kind) => {
      expect(requestedKind(name)).toBe(kind);
    },
  );

  test.each(['a.doc', 'a.xls', 'a.ppt', 'a.exe', 'noextension', 'a.zip'])(
    'High: %s is refused (bug: legacy Office files and executables accepted by name)',
    (name) => {
      expect(() => requestedKind(name)).toThrow('Only PDF, Word');
    },
  );
});

describe('text files', () => {
  test('High: are decoded, with a byte order mark dropped (bug: a UTF-8 byte order mark reaching the model as text, or the text altered)', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...text('a,b\n1,2\n')]);
    expect(await inspectFile('t.csv', bytes)).toEqual({
      kind: 'text',
      mime: 'text/plain',
      pages: null,
      text: 'a,b\n1,2\n',
      codec: null,
    });
  });

  test('High: with invalid UTF-8 are refused (bug: bytes that are not UTF-8 text stored and sent as garbled text)', async () => {
    expect(await refusal('t.txt', new Uint8Array([0x61, 0xff, 0xfe, 0x62]))).toBe(
      'This file is not UTF-8 text.',
    );
  });

  test('High: with a NUL byte are refused (bug: a binary file renamed .txt accepted)', async () => {
    expect(await refusal('t.txt', new Uint8Array([0x61, 0, 0x62]))).toContain('binary data');
  });

  test('High: are held to 1 byte through 256 KiB (bug: an empty file accepted, or the cap off by one at the edge)', async () => {
    expect(await refusal('t.txt', new Uint8Array())).toBe('This file is empty.');
    expect(await refusal('t.txt', new Uint8Array(TEXT_MAX_BYTES).fill(0x61))).toBe('accepted');
    expect(await refusal('t.txt', new Uint8Array(TEXT_MAX_BYTES + 1).fill(0x61))).toBe(
      'A text file can be at most 256 KB.',
    );
  });
});

describe('PDFs', () => {
  test('High: are opened and their pages counted, with no text kept (bug: a PDF the model cannot read stored without its page count)', async () => {
    expect(await inspectFile('a.pdf', pdfBytes(3))).toEqual({
      kind: 'pdf',
      mime: 'application/pdf',
      pages: 3,
      text: null,
      codec: null,
    });
  });

  test('High: may have 100 pages and no more (bug: the page cap off by one, which fails the API on every later turn)', async () => {
    expect((await inspectFile('a.pdf', pdfBytes(100))).pages).toBe(100);
    expect(await refusal('a.pdf', pdfBytes(101))).toBe('101 pages. The limit is 100.');
  });

  test('High: without a PDF header are refused (bug: other bytes under a .pdf name accepted and sent as a document block)', async () => {
    expect(await refusal('a.pdf', text('hello, not a pdf'))).toBe(
      'This file is not a PDF the hub can read.',
    );
  });

  test('High: that are cut off are refused as damaged (bug: a damaged PDF accepted, then rejected by the API on every turn)', async () => {
    expect(await refusal('a.pdf', pdfBytes(3).slice(0, 120))).toBe(
      'This PDF is damaged: the hub could not read it.',
    );
  });

  test('High: with a password are refused (bug: a password-protected PDF accepted, which the API refuses)', async () => {
    expect(await refusal('a.pdf', pdfBytes(1, { encrypted: true }))).toContain(
      'password-protected',
    );
  });

  test('High: leave the caller bytes intact (bug: pdf.js detaching the buffer the caller still stores)', async () => {
    const bytes = pdfBytes(2);
    await inspectFile('a.pdf', bytes);
    expect(bytes.length).toBeGreaterThan(0);
  });
});

describe('Office files', () => {
  test('High: docx: a paragraph and a table become Markdown (bug: a docx table reaching the model as run-together words)', async () => {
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

  test('High: xlsx: every sheet is a table, dates are dates and a pipe is escaped (bug: dates shown as serial numbers, a pipe in a cell breaking its table, a sheet lost)', async () => {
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

  test("High: xlsx: an escaped NUL in a cell is dropped, not kept (bug: a cell holding an escaped NUL (`_x0000_`) decoded to a NUL that the text column refuses, so the upload's finish failed on insert and the upload stayed stuck)", async () => {
    const found = await inspectFile(
      'a.xlsx',
      xlsxBytes([{ name: 'Sheet', rows: [['a_x0000_b']] }]),
    );
    expect(found.text).toContain('| ab |');
    expect(found.text).not.toContain('\u0000');
  });

  test("High: pptx: slides follow the presentation, notes follow their slide, fields are left out (bug: slides in file-name order instead of the presentation's, notes lost, or a slide number field read as the slide's text)", async () => {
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

  test("High: under another kind or none are refused (bug: another kind's bytes under an Office name accepted)", async () => {
    const docx = docxBytes('x');
    expect(await refusal('a.xlsx', docx)).toBe('This file is not an Excel (.xlsx) workbook.');
    expect(await refusal('a.pptx', docx)).toBe(
      'This file is not a PowerPoint (.pptx) presentation.',
    );
    expect(await refusal('a.docx', zipSync({ 'a.txt': text('hi') }))).toBe(
      'This file is not a Word (.docx) document.',
    );
  });

  test('High: that are not zips are refused, naming the legacy formats (bug: a legacy .doc (an OLE file, not a zip) or any non-zip accepted as docx)', async () => {
    const legacy = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    expect(await refusal('a.docx', legacy)).toContain(
      'Older .doc, .xls and .ppt files are not taken.',
    );
  });

  test('High: with a damaged zip are refused as damaged (bug: a truncated zip surfacing as an unreadable server error)', async () => {
    expect(await refusal('a.docx', docxBytes('x').slice(0, 40))).toContain('This file is damaged');
  });

  test('High: with no text are refused (bug: a document with nothing to read stored, so the model is sent an empty block)', async () => {
    expect(await refusal('a.docx', docxBytes(' '))).toContain('has no text the agent could read');
  });

  test('High: whose text is over 256 KiB are refused, never cut (bug: converted text over the cap truncated or stored (the table cell would break the DB))', async () => {
    const message = await refusal('a.docx', docxBytes('word '.repeat(60_000)));
    expect(message).toBe('Too much text. The limit is 256 KB.');
  });
});
