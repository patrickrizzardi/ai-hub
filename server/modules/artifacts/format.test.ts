import { describe, expect, test } from 'bun:test';
import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { artifactBoardLink } from '../../../shared/validation/ArtifactBoard';
import { artifactIdOf, artifactLink, boardIdOf, formatMarks, isBoardLink } from './format';

const ID = '3f2b8c1e-5d4a-4b7e-9c10-2a6f8d0e1b34';

const markOf = (fields: Partial<ArtifactMarkView>): ArtifactMarkView => ({
  id: 1,
  artifactId: ID,
  number: 1,
  version: 3,
  shape: {
    type: 'circle',
    points: [
      { x: 260, y: 410 },
      { x: 120.4, y: 340 },
    ],
  },
  comment: 'Make this bigger',
  elementSelector: 'main > section.pricing > h2',
  elementSnippet: 'Plans for every team',
  createdAt: new Date(0),
  sentAt: null,
  sentSessionId: null,
  ...fields,
});

describe('artifactIdOf', () => {
  // High tier (parser). Bug caught: a link the owner pastes (path, with a host, with a query or
  // fragment, upper case) not read back to its id, or text that merely contains an id read as one.
  test('reads a bare id, a path and a full link, and nothing else', () => {
    expect(artifactIdOf(ID)).toBe(ID);
    expect(artifactIdOf(` ${ID.toUpperCase()} `)).toBe(ID);
    expect(artifactIdOf(artifactLink(ID))).toBe(ID);
    expect(artifactIdOf(`https://hub.example.com:8443/artifacts/${ID}`)).toBe(ID);
    expect(artifactIdOf(`http://localhost:5173/artifacts/${ID}/?version=2#top`)).toBe(ID);
    expect(artifactIdOf(`see /artifacts/${ID}`)).toBeNull();
    expect(artifactIdOf(`/notartifacts/${ID}`)).toBeNull();
    expect(artifactIdOf(`/artifacts/${ID}x`)).toBeNull();
    expect(artifactIdOf('/artifacts/12')).toBeNull();
    expect(artifactIdOf('')).toBeNull();
  });
});

describe('formatMarks', () => {
  const artifact = { id: ID, title: 'Pricing "v2"', latestVersion: 4 };

  // High tier (the text an agent acts on). Bug caught: a circle's box taken from the first and
  // last points instead of every point, a field shown when it is empty, a quote in the title or
  // snippet breaking the line, a comment's second line escaping its entry, no block for no marks
  // being anything but empty.
  test('formats one block with an entry per mark', () => {
    const text = formatMarks(artifact, [
      markOf({}),
      markOf({
        number: 2,
        version: 4,
        shape: { type: 'pin', points: [{ x: 10.6, y: 20 }] },
        elementSelector: null,
        elementSnippet: 'say "hi"',
        comment: 'first\nsecond',
      }),
      markOf({
        number: 3,
        shape: {
          type: 'arrow',
          points: [
            { x: 1, y: 2 },
            { x: 50, y: 60 },
            { x: 5, y: 6 },
          ],
        },
        elementSnippet: null,
        comment: '  ',
      }),
    ]);
    expect(text).toBe(
      [
        `[Artifact marks: "Pricing \\"v2\\"" /artifacts/${ID}, latest version 4]`,
        '- Mark 1 (circle, on version 3) at (120,340)-(260,410)',
        '  Element: main > section.pricing > h2',
        '  Snippet: "Plans for every team"',
        '  Comment: Make this bigger',
        '- Mark 2 (pin, on version 4) at (11,20)',
        '  Snippet: "say \\"hi\\""',
        '  Comment: first',
        '    second',
        '- Mark 3 (arrow, on version 3) from (1,2) to (5,6)',
        '  Element: main > section.pricing > h2',
      ].join('\n'),
    );
    expect(formatMarks(artifact, [])).toBe('');
  });
});

describe('boardIdOf and isBoardLink', () => {
  // High tier (parser). Bug caught: a board link read as an artifact id (so artifact_read would
  // look up the wrong table), a link with a host, query or upper case not read back to its id, an
  // artifact link read as a board, or text that merely contains a link read as one.
  test('reads a board link, with a host, a query or in upper case, and a bare id', () => {
    expect(boardIdOf(artifactBoardLink(ID))).toBe(ID);
    expect(boardIdOf(`https://hub.example/artifacts/boards/${ID.toUpperCase()}?x=1#y`)).toBe(ID);
    expect(boardIdOf(ID)).toBe(ID);
  });

  test('does not read an artifact link, or a sentence, as a board', () => {
    expect(boardIdOf(artifactLink(ID))).toBeNull();
    expect(boardIdOf(`see /artifacts/boards/${ID} please`)).toBeNull();
    expect(boardIdOf('/artifacts/boards/not-an-id')).toBeNull();
  });

  test('a board link is never read as an artifact id', () => {
    expect(artifactIdOf(artifactBoardLink(ID))).toBeNull();
    expect(isBoardLink(artifactBoardLink(ID))).toBe(true);
    expect(isBoardLink(`https://hub.example/artifacts/boards/${ID}`)).toBe(true);
    expect(isBoardLink(artifactLink(ID))).toBe(false);
    expect(isBoardLink(ID)).toBe(false);
  });
});
