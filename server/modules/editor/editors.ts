import { randomBytes } from 'node:crypto';
import type { EditorView } from '../../../shared/validation/Editor';
import { publishRowUpdated } from '../library/rowUpdated';
import { heldPresence, onPresence } from '../liveWork/liveWork';
import { removeTree } from '../sandbox/removeTree';
import { createLocks } from '../services/instances';
import { createKeeper, LEASE_TTL_MS, realClock } from '../services/keeper';
import type { Clock } from '../services/keeper';
import { accessOf, rootsView } from './access';
import type { BoundRoot, PlaceRoot } from './access';
import { EditorError } from './errors';
import { EditorLaunchFailed, launchEditor } from './launch';
import type { EditorLaunch, RunningEditor } from './launch';
import { editorScratchRoot, projectEditorData } from './paths';
import { placeOfProject } from './place';
import type { Place } from './place';
import { PRESENCE_FILE_DEBOUNCE_MS } from '../../../shared/validation/EditorPresence';
import { writePresenceFile } from './presence/presenceFile';
import { createPresenceFeed } from './presence/presenceFeed';
import { worktreeLaneSubjects } from './presence/worktreeLanes';
import type { EditorRoots, PresenceSink } from './presence/presenceFeed';
import { createRootEvents } from './rootEvents';
import { writeWorkspace } from './workspace';
import { isRunning } from './editorState';
import type { Editor } from './editorState';

export type { Place } from './place';
export type { PlaceRoot } from './access';

/*
 * The running editors (docs/editor.md): at most one per project, in process memory, since the hub
 * is one process and its exit ends every editor (bwrap's --die-with-parent). What each is:
 *
 *   starting  open() registered it and its launch runs in the background (launch.ts); its url is
 *             already known, the proxy does not route to it yet
 *   ready     its server answers; the proxy routes to it (route) and counts its windows
 *   failed    its launch failed, or its server stopped on its own once ready; kept, with the reason,
 *             until the next open (which starts afresh) or a stop
 *   stopped   final: forgotten at once, pushed once with why
 * Every change of state is pushed to the owner (rowUpdated kind editor). open, stop, attach, unlock
 * and lock, and the stops the hub makes itself (idle, shutdown, the project's delete), each run
 * under the project's lock, so two never interleave on one project.
 *
 * The roots. An editor holds every live worktree of its project as a root of its workspace
 * (workspace.ts). `known` is the project's live worktrees as the editor last heard of them
 * (worktreeAdded, worktreeRemoved, which worktrees/lifecycle.ts calls); `bound` is the ones its
 * launch put in the sandbox, each with its access (access.ts): the owner's own read-write, an
 * agent's read-only until unlocked. A worktree made after the launch is known and not bound
 * (attached: false) until attach restarts the editor with it. A worktree removed is dropped from
 * both and from the workspace file at once, with no restart (the editor follows the file live), if
 * it was bound read-only; a read-write one is first taken out by a restart without it (detachRoot,
 * which a removal calls before its last look at what the worktree holds), so no save can land late.
 * `unlocked` is the agent worktrees the owner unlocked, held with this editor in memory only: a
 * stop, a failed editor opened again and a hub restart each leave every agent worktree locked.
 * Unlock, lock and attach restart the editor (relaunch): the running one is stopped and its process
 * gone, then a new one starts with the changed binds under a new launch id on the same origin, so
 * the browser's VS Code state for the workspace is found again.
 *
 * Idle stop, with the services' keeper as it is (services/keeper.ts), keyed by a serial number per
 * launch: each proxied websocket (a browser window's connection to its server, proxy.ts) holds a
 * lease from its upgrade to its close, and the idle timer runs whenever a ready editor has none,
 * from the moment it is ready: no window for idleMinutes and it is stopped. VS Code's server has no
 * idle stop of its own, and a closed window's extension host would otherwise live on for its
 * reconnection grace time (launch.ts).
 *
 * Each project's editor has an origin of its own, the same at every launch of that project
 * (projectOrigin): `p<projectId>.` before the host of EDITOR_PUBLIC_ORIGIN. Two projects' editors
 * are two origins, so the browser keeps their storage apart and neither page can script the other;
 * a relaunch lands on the origin it had, so its browser-kept VS Code state is still there. The
 * launch id is 128 random bits in hex: the editor's base path, the unguessable part of its url. The
 * proxy routes a request only when both agree: the launch id in the path names a ready editor whose
 * origin's host is the request's Host. The launch id is never logged or shown except inside the url
 * handed to the owner.
 */

export const DEFAULT_IDLE_MINUTES = 30;
// windows (proxied websockets) one editor takes at once; a workbench opens two per browser tab
export const MAX_WINDOWS = 16;

const LAUNCH_ID = /^[0-9a-f]{32}$/;

export const isLaunchId = (id: string): boolean => LAUNCH_ID.test(id);

export interface EditorsOptions {
  launch: (launch: EditorLaunch) => Promise<RunningEditor>;
  clock: Clock;
  // read every time a timer starts
  idleMinutes: () => number;
  // the project's place, or an EditorError saying why there is none
  place: (userId: number, projectId: number) => Promise<Place>;
  // the origin of this project's editor as a browser reaches it; throws an EditorError when the hub
  // has no usable EDITOR_PUBLIC_ORIGIN
  origin: (projectId: number) => string;
  // writes the project's workspace file for the roots (workspace.ts); the launch and a removal use it
  writeWorkspace: (projectId: number, roots: ReadonlyArray<BoundRoot>) => Promise<void>;
  publish: (userId: number, view: EditorView) => void;
  // keeps the presence file of each running editor current (presence/presenceFeed.ts)
  presence: PresenceSink;
}

export interface Editors {
  // the project's editor: the one starting or ready, else a new one, which starts in the background
  // with every agent worktree locked
  open: (userId: number, projectId: number) => Promise<EditorView>;
  statusOf: (userId: number, projectId: number) => EditorView;
  stop: (userId: number, projectId: number) => Promise<EditorView>;
  // restarts the starting or ready editor with every live worktree attached; the view as it is,
  // with no restart, when all are attached already
  attach: (userId: number, projectId: number) => Promise<EditorView>;
  // restarts the starting or ready editor with the agent worktree bound read-write, or read-only
  // again (with every live worktree attached); the view as it is when it is so already. An
  // EditorError for a worktree that is not a root of it, or an owner's own, which is never locked
  unlock: (userId: number, projectId: number, worktreeId: number) => Promise<EditorView>;
  lock: (userId: number, projectId: number, worktreeId: number) => Promise<EditorView>;
  // the launch id and url of the user's ready editor of this project, for a sign-in ticket
  // (signIn.ts); an EditorError when it has none, or it is not ready
  readyLaunch: (userId: number, projectId: number) => { launchId: string; url: string };
  // for the proxy: the socket and origin of the ready editor this launch id names, when it is the
  // user's
  route: (launchId: string, userId: number) => Route | null;
  // for the proxy: a window opened on the launch; `close` ends it when the editor stops. Null when
  // the editor is not ready or already has MAX_WINDOWS; else the window's end, called once
  windowOpened: (launchId: string, close: () => void) => (() => void) | null;
  // the hub's own events (worktrees/lifecycle.ts): a worktree made, and one removed, which leaves
  // the workspace with no restart. Never throw; a failure is logged
  worktreeAdded: (projectId: number, root: PlaceRoot) => Promise<void>;
  worktreeRemoved: (projectId: number, worktreeId: number) => Promise<void>;
  // a removal's first step for a read-write root (worktrees/lifecycle.ts, once the worktree is
  // held): restarts the editor without that root and settles once the old process is gone, so
  // nothing the editor holds can still save into the folder. True when it did, and the caller
  // reads what the worktree holds again; false when the root is not bound read-write in a running
  // editor (a read-only root just drops live, worktreeRemoved). Never throws; a failed restart
  // leaves the editor stopped, which closes the same window
  detachRoot: (projectId: number, worktreeId: number) => Promise<boolean>;
  // the hub's own stops (a project's delete, shutdown); each settles once the process is gone
  stopProject: (projectId: number, reason: string) => Promise<void>;
  stopAll: (reason: string) => Promise<void>;
}

export interface Route {
  socket: string;
  // the editor's own origin (projectOrigin), lowercased: the only host it is served on
  origin: string;
}

const notOpen = (): EditorError =>
  new EditorError('No editor is open for that project', 'notFound');

const notRunning = (): EditorError =>
  new EditorError(
    'That editor is not starting or ready; open it first, and a failed one starts afresh',
    'conflict',
  );

// Work a callback starts and cannot wait for; a failure is logged, never thrown.
const inBackground = (work: Promise<unknown>, what: string): void => {
  work.catch((error: unknown) => {
    console.error(`${what} failed`, error);
  });
};

const COULD_NOT_START = "The editor could not start; the hub's log says why";

const closeWindows = (editor: Editor): void => {
  for (const close of [...editor.windows]) close();
  editor.windows.clear();
};

// The roots the presence file is written for: the editor's, or null once it no longer runs.
const presenceRootsOf = (editor: Editor): EditorRoots | null =>
  isRunning(editor)
    ? { known: [...editor.known.values()], bound: [...editor.bound.values()] }
    : null;

// Writes the presence file before a launch; an editor with no file does not start.
const preparePresence = async (
  presence: PresenceSink,
  projectId: number,
  roots: EditorRoots,
): Promise<void> => {
  await presence.prepare(projectId, roots).catch((error: unknown) => {
    console.error(`Writing the presence file of project ${projectId} failed`, error);
    throw new EditorError(
      "The editor's presence file could not be written; the hub's log says why",
      'conflict',
    );
  });
};

export const createEditors = (options: EditorsOptions): Editors => {
  const byProject = new Map<number, Editor>();
  const byLaunch = new Map<string, Editor>();
  const bySerial = new Map<number, Editor>();
  const withLock = createLocks();
  let lastSerial = 0;

  const view = (editor: Editor): EditorView => ({
    projectId: editor.projectId,
    state: editor.state,
    reason: editor.reason,
    url: isRunning(editor) ? editor.url : null,
    roots: rootsView(editor.known.values(), editor.bound, editor.unlocked),
  });

  const push = (editor: Editor): void => {
    options.publish(editor.userId, view(editor));
    options.presence.rootsChanged(editor.projectId, presenceRootsOf(editor));
  };

  const forget = (editor: Editor): void => {
    if (byProject.get(editor.projectId) === editor) byProject.delete(editor.projectId);
    byLaunch.delete(editor.launchId);
    bySerial.delete(editor.serial);
  };

  // Stops one editor (any state but stopped) and settles once its process is gone, pushing it as
  // stopped unless `announce` is false (a restart pushes the new editor instead). Under its lock.
  const halt = async (editor: Editor, reason: string, announce = true): Promise<void> => {
    if (editor.state === 'stopped') return;
    editor.state = 'stopped';
    editor.reason = reason;
    editor.abort.abort(new EditorLaunchFailed(reason));
    keeper.cancelIdle(editor.serial);
    closeWindows(editor);
    forget(editor);
    await editor.starting;
    await editor.running?.stop();
    editor.running = null;
    if (announce) push(editor);
  };

  const keeper = createKeeper({
    clock: options.clock,
    leaseTtlMs: LEASE_TTL_MS,
    idleMinutes: async () => Promise.resolve(options.idleMinutes()),
    defaultMinutes: DEFAULT_IDLE_MINUTES,
    onIdle: (serial, stillDue) => {
      const editor = bySerial.get(serial);
      if (editor === undefined) return;
      const minutes = options.idleMinutes();
      inBackground(
        withLock(editor.projectId, async () => {
          if (!stillDue() || editor.state !== 'ready') return;
          await halt(editor, `Stopped after ${minutes} minutes with no window open`);
        }),
        `The idle stop of the editor of project ${editor.projectId}`,
      );
    },
    onLeasesGone: (serial) => {
      if (bySerial.get(serial)?.state === 'ready') {
        inBackground(keeper.startIdle(serial), "Starting an editor's idle timer");
      }
    },
    onChange: () => undefined,
  });

  const watchEnd = (editor: Editor, running: RunningEditor): void => {
    inBackground(
      running.ended.then((how) => {
        if (editor.state !== 'ready') return;
        editor.state = 'failed';
        editor.reason = `The editor's server stopped on its own (it ${how}); open it again`;
        editor.running = null;
        keeper.cancelIdle(editor.serial);
        closeWindows(editor);
        byLaunch.delete(editor.launchId);
        push(editor);
      }),
      `Watching the editor of project ${editor.projectId}`,
    );
  };

  const failStart = (editor: Editor, error: unknown): void => {
    if (editor.state !== 'starting') return;
    if (!(error instanceof EditorLaunchFailed)) {
      console.error(`The editor of project ${editor.projectId} failed to start`, error);
    }
    editor.state = 'failed';
    editor.reason = error instanceof EditorLaunchFailed ? error.message : COULD_NOT_START;
    byLaunch.delete(editor.launchId);
    push(editor);
  };

  const start = async (editor: Editor): Promise<void> => {
    const launched = await options
      .launch({
        launchId: editor.launchId,
        userId: editor.userId,
        projectId: editor.projectId,
        gitDir: editor.gitDir,
        roots: [...editor.bound.values()],
        signal: editor.abort.signal,
      })
      .then(
        (running) => ({ running }),
        (error: unknown) => ({ error }),
      );
    if ('error' in launched) {
      failStart(editor, launched.error);
      return;
    }
    const { running } = launched;
    if (editor.state !== 'starting') {
      await running.stop();
      return;
    }
    editor.running = running;
    editor.state = 'ready';
    watchEnd(editor, running);
    push(editor);
    inBackground(keeper.startIdle(editor.serial), "Starting an editor's idle timer");
  };

  // The user's editor of the project, in any state; not theirs answers as none.
  const ownEditor = (userId: number, projectId: number): Editor => {
    const editor = byProject.get(projectId);
    if (editor === undefined || editor.userId !== userId) throw notOpen();
    return editor;
  };

  // A new editor on `place`, starting in the background, its workspace file written first. Under
  // the project's lock, with any editor of the project stopped. `unlocked`: the read-write agents.
  const begin = async (
    userId: number,
    projectId: number,
    place: Place,
    unlocked: ReadonlySet<number>,
  ): Promise<Editor> => {
    const origin = options.origin(projectId);
    const bound = place.roots.map((root) => ({ ...root, access: accessOf(root, unlocked) }));
    await options.writeWorkspace(projectId, bound).catch((error: unknown) => {
      console.error(`Writing the workspace file of project ${projectId} failed`, error);
      throw new EditorError(
        "The editor's workspace file could not be written; the hub's log says why",
        'conflict',
      );
    });
    await preparePresence(options.presence, projectId, { known: place.roots, bound });
    lastSerial += 1;
    const launchId = randomBytes(16).toString('hex');
    const editor: Editor = {
      serial: lastSerial,
      launchId,
      userId,
      projectId,
      gitDir: place.gitDir,
      state: 'starting',
      reason: null,
      origin,
      url: `${origin}/${launchId}/`,
      known: new Map(place.roots.map((root) => [root.worktreeId, root])),
      bound: new Map(bound.map((root) => [root.worktreeId, root])),
      unlocked: new Set(unlocked),
      abort: new AbortController(),
      starting: Promise.resolve(),
      running: null,
      windows: new Set(),
    };
    byProject.set(projectId, editor);
    byLaunch.set(launchId, editor);
    bySerial.set(editor.serial, editor);
    editor.starting = start(editor);
    return editor;
  };

  const open: Editors['open'] = async (userId, projectId) =>
    withLock(projectId, async () => {
      const current = byProject.get(projectId);
      if (current !== undefined && current.userId === userId && isRunning(current)) {
        return view(current);
      }
      options.origin(projectId);
      const place = await options.place(userId, projectId);
      // a failed one of this project: nothing of it runs
      if (current !== undefined) forget(current);
      return view(await begin(userId, projectId, place, new Set()));
    });

  // Restarts `editor` on `place` with `unlocked`: the old one stopped, its process gone and not
  // announced, then a new one announced as starting. Under the lock; the caller read the place first.
  const relaunch = async (
    editor: Editor,
    place: Place,
    unlocked: ReadonlySet<number>,
  ): Promise<EditorView> => {
    await halt(editor, 'Restarting with changed roots', false);
    const next = await begin(editor.userId, editor.projectId, place, unlocked).catch(
      (error: unknown) => {
        // the old one is gone and nothing replaced it: say so rather than leave the owner's view
        // on a running editor
        push(editor);
        throw error;
      },
    );
    push(next);
    return view(next);
  };

  const whileRunning = async (
    userId: number,
    projectId: number,
    change: (editor: Editor) => Promise<EditorView>,
  ): Promise<EditorView> =>
    withLock(projectId, async () => {
      const editor = ownEditor(userId, projectId);
      if (!isRunning(editor)) throw notRunning();
      return change(editor);
    });

  const attach: Editors['attach'] = async (userId, projectId) =>
    whileRunning(userId, projectId, async (editor) => {
      const place = await options.place(userId, projectId);
      if (place.roots.every((root) => editor.bound.has(root.worktreeId))) return view(editor);
      return relaunch(editor, place, editor.unlocked);
    });

  // Unlocks or locks one agent worktree, restarting the editor when that changes it.
  const setUnlocked = async (
    userId: number,
    projectId: number,
    worktreeId: number,
    unlock: boolean,
  ): Promise<EditorView> =>
    whileRunning(userId, projectId, async (editor) => {
      const root = editor.known.get(worktreeId);
      if (root === undefined) {
        throw new EditorError('That worktree is not a root of this editor', 'notFound');
      }
      if (root.ownerWorktree) {
        throw new EditorError("The owner's own worktrees are always writable", 'conflict');
      }
      if (editor.unlocked.has(worktreeId) === unlock) return view(editor);
      const place = await options.place(userId, projectId);
      if (!place.roots.some((placed) => placed.worktreeId === worktreeId)) {
        throw new EditorError('That worktree is not a root of this editor', 'notFound');
      }
      const next = new Set(editor.unlocked);
      if (unlock) next.add(worktreeId);
      else next.delete(worktreeId);
      return relaunch(editor, place, next);
    });

  const stopOne = async (projectId: number, reason: string): Promise<void> =>
    withLock(projectId, async () => {
      const editor = byProject.get(projectId);
      if (editor !== undefined) await halt(editor, reason);
    });

  const { worktreeAdded, worktreeRemoved, detachRoot } = createRootEvents({
    withLock,
    editorOf: (projectId) => byProject.get(projectId),
    halt,
    relaunch,
    push,
    placeOf: options.place,
    writeWorkspace: options.writeWorkspace,
  });

  return {
    open,
    statusOf: (userId, projectId) => view(ownEditor(userId, projectId)),
    readyLaunch: (userId, projectId) => {
      const editor = ownEditor(userId, projectId);
      if (editor.state !== 'ready') {
        throw new EditorError('That editor is not ready', 'conflict');
      }
      return { launchId: editor.launchId, url: editor.url };
    },
    stop: async (userId, projectId) =>
      withLock(projectId, async () => {
        const editor = ownEditor(userId, projectId);
        await halt(editor, 'Stopped by its owner');
        return view(editor);
      }),
    attach,
    unlock: async (...root) => setUnlocked(...root, true),
    lock: async (...root) => setUnlocked(...root, false),
    route: (launchId, userId) => {
      const editor = byLaunch.get(launchId);
      if (editor?.state !== 'ready' || editor.userId !== userId || editor.running === null) {
        return null;
      }
      return { socket: editor.running.socket, origin: editor.origin };
    },
    windowOpened: (launchId, close) => {
      const editor = byLaunch.get(launchId);
      if (editor?.state !== 'ready' || editor.windows.size >= MAX_WINDOWS) return null;
      const held = keeper.hold([editor.serial], 'window');
      editor.windows.add(close);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        editor.windows.delete(close);
        held.release();
      };
    },
    worktreeAdded,
    worktreeRemoved,
    detachRoot,
    stopProject: stopOne,
    stopAll: async (reason) => {
      await Promise.all([...byProject.keys()].map(async (id) => stopOne(id, reason)));
    },
  };
};

// EDITOR_IDLE_MINUTES, a whole number of minutes from 1 up; unset or anything else is the default.
const readIdleMinutes = (): number => {
  const minutes = Number(Bun.env['EDITOR_IDLE_MINUTES']);
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : DEFAULT_IDLE_MINUTES;
};

const SET_IT =
  'set it to a host name the browser resolves to the proxy, such as http://editor.localhost:3300';

/*
 * EDITOR_PUBLIC_ORIGIN: the base every editor's origin is made from (projectOrigin), the editor
 * proxy's scheme, host and port as the owner's browser reaches it (compose.yml publishes the
 * proxy's port on loopback and sets it). Browsers resolve every name under `localhost` to loopback
 * by themselves, so the default base needs no DNS and no hosts entry, and a tunnel of the proxy's
 * one port carries every project's origin. The base's host has to take a label in front, so an IP
 * address is refused rather than guessed at: the answer is the base's URL, or why it cannot be
 * used, in words for the owner.
 */
export const readEditorBase = (): URL | string => {
  const given = (Bun.env['EDITOR_PUBLIC_ORIGIN'] ?? '').trim();
  if (given === '') {
    return `The hub has no editor address configured (EDITOR_PUBLIC_ORIGIN), so it can't open an editor; ${SET_IT}`;
  }
  const url = URL.canParse(given) ? new URL(given) : null;
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    return `EDITOR_PUBLIC_ORIGIN is not an http or https address, so the hub can't open an editor; ${SET_IT}`;
  }
  // the URL parser writes every IPv4 address as four decimal numbers and every IPv6 one in brackets
  if (url.hostname.startsWith('[') || /^[0-9.]+$/.test(url.hostname)) {
    return `EDITOR_PUBLIC_ORIGIN names an IP address, which can't give each project's editor a host name of its own, so the hub can't open an editor; ${SET_IT}`;
  }
  return url;
};

// The origin of project `projectId`'s editor: the base's scheme, `p<projectId>.` and the base's
// host and port (none when it is the scheme's default, as a browser's Host header leaves it).
// Lowercase, as the URL parser leaves a host.
const projectOrigin = (base: URL, projectId: number): string =>
  `${base.protocol}//p${projectId}.${base.host}`;

const originOfProject = (projectId: number): string => {
  const base = readEditorBase();
  if (typeof base === 'string') throw new EditorError(base, 'conflict');
  return projectOrigin(base, projectId);
};

let instance: Editors | null = null;

// The hub's one registry.
export const editors = (): Editors => {
  if (instance === null) {
    const presence = createPresenceFeed({
      lanes: worktreeLaneSubjects,
      held: heldPresence,
      write: writePresenceFile,
      debounceMs: PRESENCE_FILE_DEBOUNCE_MS,
    });
    onPresence(presence.presenceChanged);
    instance = createEditors({
      launch: launchEditor,
      clock: realClock,
      idleMinutes: readIdleMinutes,
      place: placeOfProject,
      origin: originOfProject,
      writeWorkspace,
      publish: (userId, row) => {
        publishRowUpdated(userId, { type: 'rowUpdated', kind: 'editor', row });
      },
      presence,
    });
  }
  return instance;
};

/*
 * Removes every editor's scratch a previous hub process left (its HOME, /tmp, sockets): the hub's
 * exit ended those editors' processes with it, so nothing uses them. Runs before the hub takes a
 * request. Never throws; a failure is logged.
 */
export const sweepEditorScratch = async (): Promise<void> => {
  await removeTree(editorScratchRoot()).catch((error: unknown) => {
    console.error("Removing the editors' leftover scratch failed", error);
  });
};

// A deleted project's editor stopped, then its data (its extensions and workspace file) removed.
export const removeProjectEditorData = async (projectId: number): Promise<void> => {
  await editors().stopProject(projectId, 'Its project was deleted');
  await removeTree(projectEditorData(projectId));
};

/*
 * Stops every editor when the hub is told to stop (SIGINT, SIGTERM), so each server gets its SIGTERM
 * and its scratch is removed rather than left for the next start's sweep. The handler stays
 * registered until the editors are stopped, so another handler that hands the signal back once it
 * is the last (relevance/haikuPicker.ts) waits for it; when nothing else listens, it hands the
 * signal back itself.
 */
export const stopEditorsOnSignals = (): void => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = (): void => {
      editors()
        .stopAll('The hub is shutting down')
        .finally(() => {
          process.off(signal, handler);
          if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
        })
        .catch((error: unknown) => {
          console.error('Stopping the editors at shutdown failed', error);
        });
    };
    process.on(signal, handler);
  }
};
