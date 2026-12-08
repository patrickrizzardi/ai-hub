import * as v from 'valibot';
import { LANE_COLOURS } from '../utils/lanes';
import { presenceKinds } from './LiveWork';

/*
 * The presence file: how the hub tells the VS Code extension in a project's editor who is reading
 * or editing which file and which root is which (docs/editor.md, "Live presence in VS Code"). There
 * is no network channel and no new sign-in: the hub writes one JSON file per project,
 * <EDITOR_DATA_ROOT>/<projectId>/presence/presence.json, and the editor's sandbox gets that folder
 * read-only. The extension (server/modules/editor/extension/) watches the folder and reads the file.
 *
 * The hub writes a temporary file in the folder and renames it over presence.json, so the extension
 * never reads half a file, and rewrites it within PRESENCE_FILE_DEBOUNCE_MS of every presence or
 * root change. It leaves expired entries out; the extension also expires every entry by its `at`
 * plus its kind's hold (PRESENCE_HOLD_MS, LiveWork.ts), so a file the hub could no longer rewrite
 * (it stopped) runs out by itself.
 *
 *  - roots: the roots the editor was launched with (each a worktree of the project). `folder` is
 *    the root's absolute path inside the sandbox, which is its path on the hub too; `lane` and
 *    `laneColour` are the client's lane for the worktree (shared/utils/lanes.ts, the same logic);
 *    `agentName` is the agent whose worktree it is, null for the owner's own; `access` is 'rw' or
 *    'ro' as the kernel bound it.
 *  - presence: one entry per worktree, path and kind, the latest tool call (LiveWork.ts
 *    PresenceEntry, with the session left out). `path` is relative to the root, with '/'; `line`
 *    is the first changed line (1-based) of an editing entry when it is known, else null; `at` is
 *    ISO text.
 */

// The file's name inside the project's presence folder (server/modules/editor/paths.ts)
export const PRESENCE_FILE_NAME = 'presence.json';

// The most the hub waits after a change before it rewrites the file (milliseconds)
export const PRESENCE_FILE_DEBOUNCE_MS = 200;

// Bumped when a change would break an extension built for the earlier shape
export const PRESENCE_FILE_VERSION = 1;

const AbsolutePathSchema = v.pipe(
  v.string(),
  v.check((path) => path.startsWith('/'), 'must be an absolute path'),
);

const LaneColourSchema = v.picklist(Object.values(LANE_COLOURS));

export const PresenceRootSchema = v.object({
  folder: AbsolutePathSchema,
  worktreeId: v.number(),
  lane: v.pipe(v.string(), v.minLength(2), v.maxLength(3)),
  laneColour: LaneColourSchema,
  agentName: v.nullable(v.string()),
  access: v.picklist(['rw', 'ro']),
});

export type PresenceRoot = v.InferOutput<typeof PresenceRootSchema>;

export const FilePresenceSchema = v.object({
  worktreeId: v.number(),
  path: v.string(),
  kind: v.picklist(presenceKinds),
  agentName: v.string(),
  line: v.nullable(v.number()),
  at: v.pipe(v.string(), v.isoTimestamp()),
});

export type FilePresence = v.InferOutput<typeof FilePresenceSchema>;

export const EditorPresenceFileSchema = v.object({
  version: v.literal(PRESENCE_FILE_VERSION),
  roots: v.array(PresenceRootSchema),
  presence: v.array(FilePresenceSchema),
});

export type EditorPresenceFile = v.InferOutput<typeof EditorPresenceFileSchema>;
