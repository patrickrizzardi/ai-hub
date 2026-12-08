import { expect, test } from 'bun:test';
import type { EditorPresenceFile } from '../../../../shared/validation/EditorPresence';
import {
  badgeFor,
  dotFor,
  markerFor,
  nextExpiryIn,
  parsePresenceFile,
  rootOfPath,
  statusFor,
  touchedPaths,
} from './presenceModel';

/*
 * What the presence extension shows, from the presence file and the clock (presenceModel.ts). The
 * extension's one job is to put these answers on the screen, so a wrong answer here is a wrong
 * badge, marker or status in front of the owner. Each test names its bug and its tier.
 */

const NOW = Date.parse('2026-12-08T10:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();

const FE_PICKER = '/w/fe/client/Picker.tsx';

const file = (presence: EditorPresenceFile['presence']): EditorPresenceFile => ({
  version: 1,
  roots: [
    {
      folder: '/w/you',
      worktreeId: 1,
      lane: 'YOU',
      laneColour: '#d5dbe1',
      agentName: null,
      access: 'rw',
    },
    {
      folder: '/w/fe',
      worktreeId: 2,
      lane: 'FE',
      laneColour: '#5b8def',
      agentName: 'Frontend Engineer',
      access: 'ro',
    },
    {
      folder: '/w/fe2',
      worktreeId: 3,
      lane: 'F2',
      laneColour: '#a77cf0',
      agentName: 'Other',
      access: 'ro',
    },
  ],
  presence,
});

const editing = (
  seconds: number,
  line: number | null = 109,
): EditorPresenceFile['presence'][number] => ({
  worktreeId: 2,
  path: 'client/Picker.tsx',
  kind: 'editing',
  agentName: 'Frontend Engineer',
  line,
  at: ago(seconds),
});

const reading = (seconds: number): EditorPresenceFile['presence'][number] => ({
  ...editing(seconds, null),
  kind: 'reading',
});

// High tier (expiry decides what the owner is told is happening now). Catches: a hold applied to the
// wrong kind (reading kept for 15 s, editing dropped at 8 s), and an off-by-one at the boundary.
test.each([
  [14.9, 'editing', true],
  [15, 'editing', false],
  [7.9, 'reading', true],
  [8, 'reading', false],
])('an entry %p s old of kind %p shows: %p', (seconds, kind, shown) => {
  const entry = kind === 'editing' ? editing(seconds) : reading(seconds);
  expect(badgeFor(file([entry]), FE_PICKER, NOW) !== null).toBe(shown);
  expect(markerFor(file([entry]), FE_PICKER, NOW) !== null).toBe(shown && kind === 'editing');
  expect(statusFor(file([entry]), FE_PICKER, NOW).presence !== null).toBe(shown);
});

// Medium tier. Catches: reading hiding editing on a file both are in, a badge without the agent and
// the time in its tooltip, and an entry shown on another worktree's file of the same relative path.
test('a file shows its strongest kind with a tooltip line per entry, and only in its own worktree', () => {
  const both = file([reading(3), editing(2)]);
  expect(badgeFor(both, FE_PICKER, NOW)).toEqual({
    kind: 'editing',
    badge: '✎',
    colour: '#3ecf8e',
    tooltip: [
      '✎ Frontend Engineer is editing this file · last write 2 s ago · line 109',
      '◎ Frontend Engineer is reading this file · 3 s ago',
    ].join('\n'),
  });
  expect(badgeFor(file([reading(1)]), FE_PICKER, NOW)).toMatchObject({
    badge: '◎',
    colour: '#7fb6e6',
  });
  // the same relative path in the owner's worktree is not the agent's file
  expect(badgeFor(both, '/w/you/client/Picker.tsx', NOW)).toBeNull();
  expect(badgeFor(both, '/w/fe/client/Other.tsx', NOW)).toBeNull();
});

// High tier (parsing untrusted file text). Catches: a path in /w/fe2 taken for /w/fe by a bare
// prefix match, a nested root losing to its parent, and a path in no root getting a status.
test('a path belongs to the root with the longest folder that holds it, matched by whole folders', () => {
  const nested = file([]);
  nested.roots.push({
    ...nested.roots[1]!,
    folder: '/w/fe/client',
    worktreeId: 4,
    lane: 'NE',
  });
  expect(rootOfPath(nested, '/w/fe/other.ts')).toMatchObject({
    root: { worktreeId: 2 },
    relative: 'other.ts',
  });
  expect(rootOfPath(nested, '/w/fe/client/Picker.tsx')).toMatchObject({
    root: { worktreeId: 4 },
    relative: 'Picker.tsx',
  });
  expect(rootOfPath(nested, '/w/fe2/a.ts')).toMatchObject({ root: { worktreeId: 3 } });
  expect(rootOfPath(nested, '/w/fex/a.ts')).toBeNull();
  expect(statusFor(nested, '/elsewhere/a.ts', NOW)).toEqual({ lane: null, presence: null });
});

// Medium tier. Catches: the after-line marker on a write whose line is unknown, a stale count, and
// the lane monogram missing from it.
test('the marker names the lane and the seconds since the write, and needs a known line', () => {
  expect(markerFor(file([editing(2, 109)]), FE_PICKER, NOW)).toEqual({
    line: 109,
    text: '✎ FE editing · 2s',
  });
  expect(markerFor(file([editing(2, null)]), FE_PICKER, NOW)).toBeNull();
});

// Medium tier. Catches: a locked root saying "Saves to", an unlocked one saying it is read-only (the
// owner would type into the wrong worktree), and the presence item naming the wrong lane or kind.
test('the status bar says where saves land, whether the root is read-only, and who is in the file', () => {
  const entry = editing(2);
  expect(statusFor(file([entry]), FE_PICKER, NOW)).toMatchObject({
    lane: { text: 'Focused: FE · read-only', colour: '#5b8def' },
    presence: { text: '✎ FE editing this file', colour: '#3ecf8e' },
  });
  expect(statusFor(file([reading(1)]), FE_PICKER, NOW).presence?.text).toBe(
    '◎ FE reading this file',
  );
  expect(statusFor(file([]), '/w/you/a.ts', NOW)).toMatchObject({
    lane: { text: 'Saves to YOU', colour: '#d5dbe1' },
    presence: null,
  });
});

// Medium tier. Catches: no dot on the folders above a file with presence, a dot kept after the entry
// runs out, and a dot for a sibling folder whose name merely starts the same.
test('folders above a live file get a dot, in the strongest colour, and touchedPaths names them', () => {
  const live = file([reading(1), editing(2)]);
  expect(dotFor(live, '/w/fe/client', NOW)).toMatchObject({ badge: '•', colour: '#3ecf8e' });
  expect(dotFor(live, '/w/fe', NOW)).not.toBeNull();
  expect(dotFor(file([reading(1)]), '/w/fe/client', NOW)).toMatchObject({ colour: '#7fb6e6' });
  expect(dotFor(live, '/w/fe/cli', NOW)).toBeNull();
  expect(dotFor(file([editing(20)]), '/w/fe/client', NOW)).toBeNull();
  expect(touchedPaths(null, live).sort()).toEqual(['/w/fe', '/w/fe/client', FE_PICKER]);
  // what ran out is still touched, so VS Code takes its badge away
  expect(touchedPaths(live, file([]))).toContain(FE_PICKER);
});

// Medium tier. Catches: the tick running on after the last entry has gone, or stopping before it.
test('the next expiry is the soonest hold left, and none when nothing is live', () => {
  expect(nextExpiryIn(file([editing(2), reading(1)]), NOW)).toBe(7000);
  expect(nextExpiryIn(file([editing(20)]), NOW)).toBeNull();
});

// High tier (untrusted file text). Catches: a half-written or foreign file crashing the extension
// host or, worse, showing as an empty list of presence instead of "paused".
test.each([
  ['', 'not valid JSON'],
  ['{', 'not valid JSON'],
  ['{"version":2,"roots":[],"presence":[]}', 'does not match its contract'],
  ['{"version":1,"roots":[{"folder":"relative"}],"presence":[]}', 'does not match its contract'],
])('a bad presence file %p is reported as paused with its problem', (text, problem) => {
  const snapshot = parsePresenceFile(text);
  expect(snapshot.ok).toBe(false);
  expect(snapshot.ok ? '' : snapshot.problem).toContain(problem);
});

test('a good presence file parses to itself', () => {
  const good = file([editing(2)]);
  expect(parsePresenceFile(JSON.stringify(good))).toEqual({ ok: true, file: good });
});
