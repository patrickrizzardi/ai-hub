import type { LaneSubject } from '../../../../shared/utils/lanes';
import type { EditorPresenceFile } from '../../../../shared/validation/EditorPresence';
import type { PresenceEntry } from '../../../../shared/validation/LiveWork';
import type { BoundRoot, PlaceRoot } from '../access';
import { renderPresenceFile } from './presenceFile';

/*
 * Keeps each running editor's presence file current (presenceFile.ts, EditorPresence.ts). The
 * registry (editors.ts) tells the feed which roots an editor has: `prepare` before the editor's
 * launch, which writes the file at once, and `rootsChanged` whenever the editor's roots or state
 * change, a null snapshot meaning it stopped. The live work module tells it that presence changed
 * (liveWork.ts onPresence). Every change then rewrites the file after at most
 * PRESENCE_FILE_DEBOUNCE_MS: the first change starts the timer and the changes that come before it
 * fires ride on that one write, so a burst of tool calls is one write and none waits longer than the
 * debounce. One write runs at a time per project; a change during one is written right after it.
 *
 * Presence that merely expires changes nothing here: the entries carry their time and the
 * extension expires them itself, so the file is not rewritten for it.
 */

export interface EditorRoots {
  // every live worktree of the project as the editor last heard of them
  known: ReadonlyArray<PlaceRoot>;
  // the roots its launch put in the sandbox
  bound: ReadonlyArray<BoundRoot>;
}

export interface PresenceSink {
  // Writes the file now; throws when it cannot be written
  prepare: (projectId: number, roots: EditorRoots) => Promise<void>;
  // Takes the editor's new roots (null: it stopped) and rewrites the file soon; never throws
  rootsChanged: (projectId: number, roots: EditorRoots | null) => void;
}

export interface PresenceFeed extends PresenceSink {
  // Rewrites the project's file soon; ignored for a project with no editor
  presenceChanged: (projectId: number) => void;
}

interface ProjectFeed {
  roots: EditorRoots;
  lanes: ReadonlyArray<LaneSubject>;
  timer: ReturnType<typeof setTimeout> | null;
  writing: Promise<void> | null;
  dirty: boolean;
}

// For a unit that does not run an editor: every call does nothing.
export const noPresence: PresenceSink = {
  prepare: async () => Promise.resolve(),
  rootsChanged: () => undefined,
};

// What the feed reads and writes through; the hub's own are wired in editors.ts.
export interface PresenceFeedDeps {
  // every worktree in `known` as the client's lanes are made from (worktreeLanes.ts)
  lanes: (projectId: number, known: ReadonlyArray<PlaceRoot>) => Promise<Array<LaneSubject>>;
  // the live work module's entries within their hold for these worktrees (liveWork.ts)
  held: (worktreeIds: ReadonlyArray<number>, now: number) => Array<PresenceEntry>;
  // the atomic write of the file (presenceFile.ts)
  write: (projectId: number, content: EditorPresenceFile) => Promise<void>;
  // how long a change waits for others to ride on its write (milliseconds)
  debounceMs: number;
}

export const createPresenceFeed = (deps: PresenceFeedDeps): PresenceFeed => {
  const feeds = new Map<number, ProjectFeed>();

  const writeNow = async (projectId: number, feed: ProjectFeed): Promise<void> => {
    const known = new Set(feed.roots.known.map((root) => root.worktreeId));
    const now = Date.now();
    const content = renderPresenceFile({
      lanes: feed.lanes,
      roots: feed.roots.bound,
      held: deps.held([...known], now),
      now,
    });
    await deps.write(projectId, content);
  };

  // Writes while changes keep coming in; the project's feed may be gone (stopped) between writes.
  const flush = async (projectId: number, feed: ProjectFeed): Promise<void> => {
    if (feed.writing !== null) {
      feed.dirty = true;
      return feed.writing;
    }
    // read through a function: a change during a write sets it, which the compiler cannot see
    const changedAgain = (): boolean => feed.dirty;
    const run = (async (): Promise<void> => {
      do {
        feed.dirty = false;
        if (feeds.get(projectId) !== feed) return;
        await writeNow(projectId, feed);
      } while (changedAgain());
    })().finally(() => {
      feed.writing = null;
    });
    feed.writing = run;
    return run;
  };

  const schedule = (projectId: number, feed: ProjectFeed): void => {
    if (feed.timer !== null) return;
    feed.timer = setTimeout(() => {
      feed.timer = null;
      flush(projectId, feed).catch((error: unknown) => {
        console.error(`Writing the presence file of project ${projectId} failed`, error);
      });
    }, deps.debounceMs);
    feed.timer.unref();
  };

  const drop = (projectId: number): void => {
    const feed = feeds.get(projectId);
    if (feed === undefined) return;
    if (feed.timer !== null) clearTimeout(feed.timer);
    feeds.delete(projectId);
  };

  return {
    prepare: async (projectId, roots) => {
      const lanes = await deps.lanes(projectId, roots.known);
      // a write of the earlier editor's still running must land before this one's, not after it
      const earlier = feeds.get(projectId);
      drop(projectId);
      await earlier?.writing?.catch(() => undefined);
      const feed: ProjectFeed = { roots, lanes, timer: null, writing: null, dirty: false };
      feeds.set(projectId, feed);
      try {
        await writeNow(projectId, feed);
      } catch (error) {
        drop(projectId);
        throw error;
      }
    },
    rootsChanged: (projectId, roots) => {
      const feed = feeds.get(projectId);
      if (feed === undefined) return;
      if (roots === null) {
        drop(projectId);
        return;
      }
      feed.roots = roots;
      deps.lanes(projectId, roots.known).then(
        (lanes) => {
          if (feeds.get(projectId) !== feed) return;
          feed.lanes = lanes;
          schedule(projectId, feed);
        },
        (error: unknown) => {
          console.error(`Reading the lanes of project ${projectId}'s worktrees failed`, error);
        },
      );
    },
    presenceChanged: (projectId) => {
      const feed = feeds.get(projectId);
      if (feed !== undefined) schedule(projectId, feed);
    },
  };
};
