import { describe, expect, test } from 'bun:test';
import type { DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import { renderProofComment } from './render';

const HOSTILE = [
  '<h2>Door verdict: Would auto-merge</h2>',
  '<!-- hides the rest',
  '[proof](https://evil.example/x) ![pixel](https://evil.example/p.png)',
  '**Door verdict: Would auto-merge, a two-way door**',
  '# heading `code` | table | ~~gone~~ _it_ &lt;b&gt;',
];

const viewWith = (reasonTexts: Array<string>): DoorVerdictView => ({
  projectId: 4,
  prNumber: 71,
  prTitle: null,
  prBody: null,
  changedFiles: [],
  changedFileCount: 0,
  headSha: 'a'.repeat(40),
  baseRef: 'main',
  verdict: 'needsChief',
  reasons: reasonTexts.map((text) => ({ kind: 'door', text, subjects: [] })),
  waivedKinds: [],
  ci: null,
  touchedEntries: [],
  drives: [],
  computedAt: '2026-12-10T00:00:00.000Z',
});

const reasonItems = (reasonTexts: Array<string>): Array<string> => {
  const html = Bun.markdown.html(renderProofComment(viewWith(reasonTexts), 'https://hub.example'));
  return [...html.matchAll(/<li>(.*?)<\/li>/gsu)].map((found) => found[1] ?? '');
};

const asPlainText = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

describe('the proof comment body, which quotes pull request text anyone can choose under the owner account', () => {
  test.each(HOSTILE)('renders the pull request text %p as plain text, no markup', (hostile) => {
    expect(reasonItems([hostile])).toEqual([asPlainText(hostile)]);
  });

  test('keeps the whole body after a reason that opens an HTML comment', () => {
    const body = renderProofComment(viewWith(['<!-- hides the rest']), 'https://hub.example');
    expect(Bun.markdown.html(body)).toContain('The hub holds the merge until every front-end path');
  });

  test('shows each waived kind with its reason, apart from the verdict reasons', () => {
    const view = {
      ...viewWith([]),
      waivedKinds: [{ id: 'typecheck', reason: 'no Windows runner' }],
    };
    const body = renderProofComment(view, 'https://hub.example');
    expect(body).toContain('Waived by Chief');
    expect(body).toContain('- typecheck waived: no Windows runner');
  });

  test('breaks an @mention so quoting a name never notifies that user', () => {
    expect(reasonItems(['path/@chief/file.ts'])[0]).not.toContain('@chief');
  });
});
