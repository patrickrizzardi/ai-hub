import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assignLanes, LANE_COLOURS } from '../../../../shared/utils/lanes';
import type { LaneSubject } from '../../../../shared/utils/lanes';
import { PRESENCE_FILE_VERSION } from '../../../../shared/validation/EditorPresence';
import type { EditorPresenceFile } from '../../../../shared/validation/EditorPresence';
import { PRESENCE_HOLD_MS } from '../../../../shared/validation/LiveWork';
import type { PresenceEntry } from '../../../../shared/validation/LiveWork';
import type { BoundRoot } from '../access';
import { projectPresenceDir, projectPresenceFile } from '../paths';

/*
 * The presence file of one project's editor (EditorPresence.ts): what it holds, and how the hub
 * writes it. The extension in the editor reads it; nothing else does.
 */

export interface PresenceFileInput {
  // every live worktree of the project, as the client's lanes are worked out from (the lanes of
  // the roots depend on the whole set: a monogram another worktree took is not handed out twice)
  lanes: ReadonlyArray<LaneSubject>;
  // the roots the editor was launched with
  roots: ReadonlyArray<BoundRoot>;
  // the live work module's held presence entries, any worktree
  held: ReadonlyArray<PresenceEntry>;
  // milliseconds since the epoch; an entry past its hold at this time is left out
  now: number;
}

const isHeldAt = (entry: PresenceEntry, now: number): boolean =>
  now - Date.parse(entry.at) < PRESENCE_HOLD_MS[entry.kind];

/*
 * The file's content: a root for each bound worktree with its lane, and the presence entries still
 * within their hold in those worktrees, oldest first. A worktree that is known and not bound has no
 * root (the sandbox has no folder for it), so its presence is left out. O((r + e) log (r + e)) time
 * and O(r + e) memory in the roots and entries.
 */
export const renderPresenceFile = ({
  lanes,
  roots,
  held,
  now,
}: PresenceFileInput): EditorPresenceFile => {
  const laneOf = assignLanes(lanes);
  const bound = new Set(roots.map((root) => root.worktreeId));
  const agentOf = new Map(lanes.map((subject) => [subject.id, subject.who]));
  return {
    version: PRESENCE_FILE_VERSION,
    roots: roots.map((root) => {
      const lane = laneOf.get(root.worktreeId);
      if (lane === undefined) {
        throw new Error(`Worktree ${root.worktreeId} is a root but has no lane`);
      }
      return {
        folder: root.path,
        worktreeId: root.worktreeId,
        lane: lane.monogram,
        laneColour: LANE_COLOURS[lane.tone],
        agentName: root.ownerWorktree ? null : (agentOf.get(root.worktreeId) ?? null),
        access: root.access,
      };
    }),
    presence: held
      .filter((entry) => bound.has(entry.worktreeId) && isHeldAt(entry, now))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .map(({ worktreeId, path, kind, agentName, line, at }) => ({
        worktreeId,
        path,
        kind,
        agentName,
        line,
        at,
      })),
  };
};

/*
 * Writes the project's presence file: the content to a temporary file in the same folder, then a
 * rename over presence.json, so a reader sees the old file or the new one and never part of one. The
 * folder is made when it is not there. Throws when the write fails; the temporary file is removed
 * then.
 */
export const writePresenceFile = async (
  projectId: number,
  content: EditorPresenceFile,
): Promise<void> => {
  const folder = projectPresenceDir(projectId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const temporary = join(folder, `.presence-${crypto.randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(content)}\n`);
    await rename(temporary, projectPresenceFile(projectId));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
};
