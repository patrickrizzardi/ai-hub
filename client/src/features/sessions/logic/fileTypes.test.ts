import { describe, expect, test } from 'bun:test';

import { opensInTab, stampOf, typeWords } from './fileTypes';

// High tier (a formatter): a wrong stamp or type word mislabels a file the owner is about to open.
describe('stampOf', () => {
  test.each([
    ['contract.pdf', 'PDF'],
    ['Report.FINAL.Docx', 'DOCX'],
    ['SessionImages.tsx', 'TSX'],
    ['README.markdown', 'MD'],
    ['events.jsonl', 'JSONL'],
    ['archive.longext', 'LONGE'],
    ['Makefile', 'FILE'],
    ['trailing.', 'FILE'],
  ])('%s is stamped %s', (name, stamp) => {
    expect(stampOf(name)).toBe(stamp);
  });
});

describe('typeWords', () => {
  test.each([
    [{ name: 'a.pdf', kind: 'pdf' }, 'PDF'],
    [{ name: 'a.docx', kind: 'docx' }, 'Word document'],
    [{ name: 'a.xlsx', kind: 'xlsx' }, 'Excel workbook'],
    [{ name: 'a.pptx', kind: 'pptx' }, 'PowerPoint'],
    [{ name: 'a.tsx', kind: 'text' }, 'TypeScript'],
    [{ name: 'a.CSV', kind: 'text' }, 'CSV'],
    [{ name: 'notes', kind: 'text' }, 'Text'],
  ] as const)('%o reads %s', (file, words) => {
    expect(typeWords(file)).toBe(words);
  });
});

describe('opensInTab', () => {
  test('a PDF and text open in a tab; Office files do not', () => {
    expect(opensInTab('pdf')).toBe(true);
    expect(opensInTab('text')).toBe(true);
    expect(opensInTab('docx')).toBe(false);
    expect(opensInTab('xlsx')).toBe(false);
    expect(opensInTab('pptx')).toBe(false);
  });
});
