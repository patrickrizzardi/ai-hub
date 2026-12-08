import * as v from 'valibot';
import { EditorPresenceFileSchema } from '../../../../shared/validation/EditorPresence';
import type {
  EditorPresenceFile,
  FilePresence,
  PresenceRoot,
} from '../../../../shared/validation/EditorPresence';
import { PRESENCE_HOLD_MS } from '../../../../shared/validation/LiveWork';
import type { PresenceKind } from '../../../../shared/validation/LiveWork';

/*
 * What the presence extension shows, worked out from the presence file (EditorPresence.ts) and the
 * time, with no VS Code in it: extension.ts turns each answer into VS Code's own objects. Colours
 * and glyphs are the approved design's (docs/design/ui-standards.md "Editor"): editing ✎ green,
 * reading ◎ blue.
 */

export const EDITING_COLOUR = '#3ecf8e';
export const READING_COLOUR = '#7fb6e6';
export const PAUSED_COLOUR = '#f5a524';

const GLYPH: Record<PresenceKind, string> = { editing: '✎', reading: '◎' };
export const COLOUR: Record<PresenceKind, string> = {
  editing: EDITING_COLOUR,
  reading: READING_COLOUR,
};

// What reading the file gave: its content, or why it cannot be used
export type PresenceSnapshot =
  | { readonly ok: true; readonly file: EditorPresenceFile }
  | { readonly ok: false; readonly problem: string };

const validated = (json: unknown): PresenceSnapshot => {
  const parsed = v.safeParse(EditorPresenceFileSchema, json);
  if (parsed.success) return { ok: true, file: parsed.output };
  return {
    ok: false,
    problem: `The presence file does not match its contract: ${parsed.issues[0].message}`,
  };
};

// Parses the file's text. Never throws: a bad file is a snapshot that says what is wrong with it.
export const parsePresenceFile = (text: string): PresenceSnapshot => {
  try {
    return validated(JSON.parse(text));
  } catch {
    return { ok: false, problem: 'The presence file is not valid JSON' };
  }
};

// An entry is shown from its `at` for the hold of its kind (the schema makes `at` a time).
const isLive = (entry: FilePresence, now: number): boolean =>
  now - Date.parse(entry.at) < PRESENCE_HOLD_MS[entry.kind];

export const liveEntries = (file: EditorPresenceFile, now: number): Array<FilePresence> =>
  file.presence.filter((entry) => isLive(entry, now));

/*
 * The root a file belongs to and its path in it: the root with the longest folder that holds the
 * path, so a root inside another wins. Null for a path in no root. O(r) time in the roots.
 */
export const rootOfPath = (
  file: EditorPresenceFile,
  fsPath: string,
): { root: PresenceRoot; relative: string } | null => {
  let best: PresenceRoot | null = null;
  for (const root of file.roots) {
    const folder = root.folder.endsWith('/') ? root.folder : `${root.folder}/`;
    if (!fsPath.startsWith(folder)) continue;
    if (best === null || root.folder.length > best.folder.length) best = root;
  }
  if (best === null) return null;
  const folder = best.folder.endsWith('/') ? best.folder : `${best.folder}/`;
  return { root: best, relative: fsPath.slice(folder.length) };
};

const dirnameOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

// The root's folder joined with a relative path, as VS Code names the file
export const fsPathOf = (root: PresenceRoot, relative: string): string =>
  `${root.folder.endsWith('/') ? root.folder.slice(0, -1) : root.folder}/${relative}`;

// The live entries on one file: editing first, then reading, each newest first.
export const entriesOnFile = (
  file: EditorPresenceFile,
  fsPath: string,
  now: number,
): Array<FilePresence> => {
  const found = rootOfPath(file, fsPath);
  if (found === null) return [];
  return liveEntries(file, now)
    .filter((entry) => entry.worktreeId === found.root.worktreeId && entry.path === found.relative)
    .sort(
      (a, b) =>
        Number(b.kind === 'editing') - Number(a.kind === 'editing') ||
        Date.parse(b.at) - Date.parse(a.at),
    );
};

const secondsAgo = (entry: FilePresence, now: number): number =>
  Math.max(0, Math.floor((now - Date.parse(entry.at)) / 1000));

const tooltipLine = (entry: FilePresence, now: number): string => {
  const ago = secondsAgo(entry, now);
  if (entry.kind === 'reading') {
    return `${GLYPH.reading} ${entry.agentName} is reading this file · ${ago} s ago`;
  }
  const line = entry.line === null ? '' : ` · line ${entry.line}`;
  return `${GLYPH.editing} ${entry.agentName} is editing this file · last write ${ago} s ago${line}`;
};

export interface FileBadge {
  readonly kind: PresenceKind;
  // the one character VS Code shows after the file's name
  readonly badge: string;
  readonly colour: string;
  readonly tooltip: string;
}

// The badge for a file: its strongest live entry's glyph and colour, and a tooltip line for each.
export const badgeFor = (
  file: EditorPresenceFile,
  fsPath: string,
  now: number,
): FileBadge | null => {
  const entries = entriesOnFile(file, fsPath, now);
  const [strongest] = entries;
  if (strongest === undefined) return null;
  return {
    kind: strongest.kind,
    badge: GLYPH[strongest.kind],
    colour: COLOUR[strongest.kind],
    tooltip: entries.map((entry) => tooltipLine(entry, now)).join('\n'),
  };
};

export interface FolderDot {
  readonly kind: PresenceKind;
  readonly badge: string;
  readonly colour: string;
  readonly tooltip: string;
}

/*
 * The dot on a folder (or a root) that holds a file with live presence, in its strongest kind's
 * colour. It is made here rather than left to VS Code's propagation, which would take git's colour
 * when git also marks the folder. O(e) time in the entries.
 */
export const dotFor = (file: EditorPresenceFile, fsPath: string, now: number): FolderDot | null => {
  const inside = liveEntries(file, now).filter((entry) => {
    const root = file.roots.find((candidate) => candidate.worktreeId === entry.worktreeId);
    if (root === undefined) return false;
    const prefix = `${fsPath.endsWith('/') ? fsPath.slice(0, -1) : fsPath}/`;
    return fsPathOf(root, entry.path).startsWith(prefix);
  });
  if (inside.length === 0) return null;
  const kind: PresenceKind = inside.some((entry) => entry.kind === 'editing')
    ? 'editing'
    : 'reading';
  return {
    kind,
    badge: '•',
    colour: COLOUR[kind],
    tooltip: `${kind === 'editing' ? 'An agent is editing' : 'An agent is reading'} a file in here`,
  };
};

export interface LineMarker {
  // 1-based
  readonly line: number;
  readonly text: string;
}

// "✎ FE editing · 2s" on the line the newest editing entry last wrote; none without a known line.
export const markerFor = (
  file: EditorPresenceFile,
  fsPath: string,
  now: number,
): LineMarker | null => {
  const found = rootOfPath(file, fsPath);
  const editing = entriesOnFile(file, fsPath, now).find((entry) => entry.kind === 'editing');
  if (found === null || editing === undefined || editing.line === null) return null;
  return {
    line: editing.line,
    text: `${GLYPH.editing} ${found.root.lane} editing · ${secondsAgo(editing, now)}s`,
  };
};

export interface StatusText {
  readonly text: string;
  readonly colour: string | null;
  readonly tooltip: string;
}

/*
 * The two status bar items for the active file: where its saves go ("Saves to FE", or "FE ·
 * read-only"), and who is in it ("✎ FE editing this file"). Each is null when it has nothing to
 * say: the file is in no root, or nobody is in it. The lane item is in the lane's colour.
 */
export const statusFor = (
  file: EditorPresenceFile,
  fsPath: string,
  now: number,
): { lane: StatusText | null; presence: StatusText | null } => {
  const found = rootOfPath(file, fsPath);
  if (found === null) return { lane: null, presence: null };
  const { root } = found;
  const whose = root.agentName === null ? 'Your worktree' : `${root.agentName}'s worktree`;
  const lane: StatusText =
    root.access === 'rw'
      ? {
          text: `Saves to ${root.lane}`,
          colour: root.laneColour,
          tooltip: `${whose}: saves in this file land here`,
        }
      : {
          text: `Focused: ${root.lane} · read-only`,
          colour: root.laneColour,
          tooltip: `${whose} is read-only here; unlock it in the hub's Editor tab to save into it`,
        };
  const [strongest] = entriesOnFile(file, fsPath, now);
  const presence: StatusText | null =
    strongest === undefined
      ? null
      : {
          text: `${GLYPH[strongest.kind]} ${root.lane} ${strongest.kind === 'editing' ? 'editing' : 'reading'} this file`,
          colour: COLOUR[strongest.kind],
          tooltip: entriesOnFile(file, fsPath, now)
            .map((entry) => tooltipLine(entry, now))
            .join('\n'),
        };
  return { lane, presence };
};

// The status shown when the presence file cannot be used: the design's "⚠ Live presence paused"
export const pausedStatus = (problem: string): StatusText => ({
  text: '⚠ Live presence paused',
  colour: PAUSED_COLOUR,
  tooltip: problem,
});

/*
 * The paths (absolute) of the files that have an entry in `before` or `after`, and of every folder
 * above them up to their root's folder: the ones whose badge or dot may change between the two.
 * O(e) time and memory in the entries.
 */
export const touchedPaths = (
  before: EditorPresenceFile | null,
  after: EditorPresenceFile | null,
): Array<string> => {
  const paths = new Set<string>();
  for (const file of [before, after]) {
    if (file === null) continue;
    for (const entry of file.presence) {
      const root = file.roots.find((candidate) => candidate.worktreeId === entry.worktreeId);
      if (root === undefined) continue;
      const path = fsPathOf(root, entry.path);
      paths.add(path);
      // and every folder above it, up to the root's own folder, whose dot may come or go
      for (
        let folder = dirnameOf(path);
        folder.length >= root.folder.length;
        folder = dirnameOf(folder)
      ) {
        paths.add(folder);
        if (folder === root.folder) break;
      }
    }
  }
  return [...paths];
};

// How long until the next entry in `file` runs out (milliseconds, at least 0); null when none is live.
export const nextExpiryIn = (file: EditorPresenceFile, now: number): number | null => {
  let soonest: number | null = null;
  for (const entry of liveEntries(file, now)) {
    const left = Date.parse(entry.at) + PRESENCE_HOLD_MS[entry.kind] - now;
    if (soonest === null || left < soonest) soonest = left;
  }
  return soonest === null ? null : Math.max(0, soonest);
};
