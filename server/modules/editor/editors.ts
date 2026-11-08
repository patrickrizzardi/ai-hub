import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import * as v from 'valibot';
import Project from '../../database/models/Project';
import Worktree from '../../database/models/Worktree';
import { EditorOpenSchema } from '../../../shared/validation/Editor';
import type { EditorState, EditorView } from '../../../shared/validation/Editor';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { publishRowUpdated } from '../library/rowUpdated';
import { removeTree } from '../sandbox/removeTree';
import { createLocks } from '../services/instances';
import { createKeeper, LEASE_TTL_MS, realClock } from '../services/keeper';
import type { Clock } from '../services/keeper';
import { isRepoPath, isWorktreePath, repoPath } from '../worktrees/paths';
import { isBeingRemoved } from '../worktrees/store';
import { EditorError } from './errors';
import { EditorLaunchFailed, launchEditor } from './launch';
import type { EditorLaunch, RunningEditor } from './launch';
import { editorScratchRoot, projectEditorData } from './paths';

/*
 * The running editors (docs/editor.md): at most one per worktree, in process memory, since the hub
 * is one process and its exit ends every editor (bwrap's --die-with-parent). What each is:
 *
 *   starting  open() registered it and its launch runs in the background (launch.ts); its url is
 *             already known, the proxy does not route to it yet
 *   ready     its server answers; the proxy routes to it (route) and counts its windows
 *   failed    its launch failed, or its server stopped on its own once ready; kept, with the reason,
 *             until the next open (which starts afresh) or a stop
 *   stopped   final: forgotten at once, pushed once with why
 * Every change of state is pushed to the owner (rowUpdated kind editor). open, stop and the stops
 * the hub makes itself (idle, a worktree's removal, shutdown) each run under the
 * worktree's lock, so two never interleave on one worktree.
 *
 * Idle stop, with the services' keeper as it is (services/keeper.ts), keyed by a serial number per
 * launch: each proxied websocket (a browser window's connection to its server, proxy.ts) holds a
 * lease from its upgrade to its close, and the idle timer runs whenever a ready editor has none,
 * from the moment it is ready: no window for idleMinutes and it is stopped. VS Code's server has no
 * idle stop of its own, and a closed window's extension host would otherwise live on for its
 * reconnection grace time (launch.ts).
 *
 * A worktree's editor is stopped, and its process gone, before a removal deletes the worktree's
 * folder (worktrees/lifecycle.ts removeWorktree calls stopWorktreeEditor after holdForRemoval), and
 * no editor opens on a worktree a removal holds, so a removal never deletes a folder under a running
 * editor.
 *
 * Each worktree's editor has an origin of its own, the same at every launch of that worktree
 * (worktreeOrigin): `w<worktreeId>.` before the host of EDITOR_PUBLIC_ORIGIN. Two worktrees' editors
 * are two origins, so the browser keeps their storage apart and neither page can script the other;
 * a relaunch of one worktree lands on the origin it had, so its browser-kept VS Code state is still
 * there. The launch id is 128 random bits in hex: the editor's base path, the unguessable part of
 * its url. The proxy routes a request only when both agree: the launch id in the path names a ready
 * editor whose origin's host is the request's Host. The launch id is never logged or shown except
 * inside the url handed to the owner.
 */

export const DEFAULT_IDLE_MINUTES = 30;
// windows (proxied websockets) one editor takes at once; a workbench opens two per browser tab
export const MAX_WINDOWS = 16;

const LIVE: ReadonlyArray<string> = liveWorktreeStatuses;
const LAUNCH_ID = /^[0-9a-f]{32}$/;

export const isLaunchId = (id: string): boolean => LAUNCH_ID.test(id);

// Where an editor runs: a live worktree's folder, its repository and its session.
export type Place = EditorLaunch['worktree'];

export interface EditorsOptions {
  launch: (launch: EditorLaunch) => Promise<RunningEditor>;
  clock: Clock;
  // read every time a timer starts
  idleMinutes: () => number;
  // the worktree's place, or an EditorError saying why there is none
  place: (userId: number, projectId: number, worktreeId: number) => Promise<Place>;
  // the origin of this worktree's editor as a browser reaches it; throws an EditorError when the hub
  // has no usable EDITOR_PUBLIC_ORIGIN
  origin: (worktreeId: number) => string;
  publish: (userId: number, view: EditorView) => void;
}

export interface Editors {
  // the worktree's editor: the one starting or ready, else a new one, which starts in the background
  open: (userId: number, projectId: number, body: unknown) => Promise<EditorView>;
  statusOf: (userId: number, projectId: number, worktreeId: number) => EditorView;
  stop: (userId: number, projectId: number, worktreeId: number) => Promise<EditorView>;
  // the launch id and url of the user's ready editor of this worktree, for a sign-in ticket
  // (signIn.ts); an EditorError when it has none, or it is not ready
  readyLaunch: (
    userId: number,
    projectId: number,
    worktreeId: number,
  ) => { launchId: string; url: string };
  // for the proxy: the socket and origin of the ready editor this launch id names, when it is the
  // user's
  route: (launchId: string, userId: number) => Route | null;
  // for the proxy: a window opened on the launch; `close` ends it when the editor stops. Null when
  // the editor is not ready or already has MAX_WINDOWS; else the window's end, called once
  windowOpened: (launchId: string, close: () => void) => (() => void) | null;
  // the hub's own stops (a worktree's removal, shutdown); each settles once the process is gone
  stopWorktreeEditor: (worktreeId: number, reason: string) => Promise<void>;
  stopAll: (reason: string) => Promise<void>;
}

export interface Route {
  socket: string;
  // the editor's own origin (worktreeOrigin), lowercased: the only host it is served on
  origin: string;
}

interface Editor {
  serial: number;
  launchId: string;
  userId: number;
  projectId: number;
  worktreeId: number;
  state: EditorState;
  reason: string | null;
  origin: string;
  url: string;
  abort: AbortController;
  // the background start, settled once its launch has given everything back or is running
  starting: Promise<void>;
  running: RunningEditor | null;
  windows: Set<() => void>;
}

const notOpen = (): EditorError =>
  new EditorError('No editor is open for that worktree', 'notFound');

// Work a callback starts and cannot wait for; a failure is logged, never thrown.
const inBackground = (work: Promise<unknown>, what: string): void => {
  work.catch((error: unknown) => {
    console.error(`${what} failed`, error);
  });
};

export const createEditors = (options: EditorsOptions): Editors => {
  const byWorktree = new Map<number, Editor>();
  const byLaunch = new Map<string, Editor>();
  const bySerial = new Map<number, Editor>();
  const withLock = createLocks();
  let lastSerial = 0;

  const view = (editor: Editor): EditorView => ({
    projectId: editor.projectId,
    worktreeId: editor.worktreeId,
    state: editor.state,
    reason: editor.reason,
    url: editor.state === 'starting' || editor.state === 'ready' ? editor.url : null,
  });

  const push = (editor: Editor): void => {
    options.publish(editor.userId, view(editor));
  };

  const forget = (editor: Editor): void => {
    if (byWorktree.get(editor.worktreeId) === editor) byWorktree.delete(editor.worktreeId);
    byLaunch.delete(editor.launchId);
    bySerial.delete(editor.serial);
  };

  const closeWindows = (editor: Editor): void => {
    for (const close of [...editor.windows]) close();
    editor.windows.clear();
  };

  // Stops one editor (any state but stopped) and settles once its process is gone. Under its lock.
  const halt = async (editor: Editor, reason: string): Promise<void> => {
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
    push(editor);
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
        withLock(editor.worktreeId, async () => {
          if (!stillDue() || editor.state !== 'ready') return;
          await halt(editor, `Stopped after ${minutes} minutes with no window open`);
        }),
        `The idle stop of the editor of worktree ${editor.worktreeId}`,
      );
    },
    onLeasesGone: (serial) => {
      if (bySerial.get(serial)?.state === 'ready') {
        inBackground(keeper.startIdle(serial), "Starting an editor's idle timer");
      }
    },
    onChange: () => undefined,
  });

  // A ready editor's server that exits with nobody stopping it: failed, its windows closed.
  const watchEnd = (editor: Editor, running: RunningEditor): void => {
    inBackground(
      running.ended.then((how) => {
        if (editor.state !== 'ready') return;
        editor.state = 'failed';
        editor.reason = `The editor's server stopped on its own (it ${how}); open it again to start a fresh one`;
        editor.running = null;
        keeper.cancelIdle(editor.serial);
        closeWindows(editor);
        byLaunch.delete(editor.launchId);
        push(editor);
      }),
      `Watching the editor of worktree ${editor.worktreeId}`,
    );
  };

  // A launch that failed while it was still wanted: failed, with its reason.
  const failStart = (editor: Editor, error: unknown): void => {
    if (editor.state !== 'starting') return;
    if (!(error instanceof EditorLaunchFailed)) {
      console.error(`The editor of worktree ${editor.worktreeId} failed to start`, error);
    }
    editor.state = 'failed';
    editor.reason =
      error instanceof EditorLaunchFailed
        ? error.message
        : "The editor could not start; the hub's log says why";
    byLaunch.delete(editor.launchId);
    push(editor);
  };

  const start = async (editor: Editor, place: Place): Promise<void> => {
    const launched = await options
      .launch({
        launchId: editor.launchId,
        userId: editor.userId,
        projectId: editor.projectId,
        worktreeId: editor.worktreeId,
        worktree: place,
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

  const ownEditor = (userId: number, projectId: number, worktreeId: number): Editor => {
    const editor = byWorktree.get(worktreeId);
    if (editor === undefined || editor.userId !== userId || editor.projectId !== projectId) {
      throw notOpen();
    }
    return editor;
  };

  const open: Editors['open'] = async (userId, projectId, body) => {
    const { worktreeId } = v.parse(EditorOpenSchema, body ?? {});
    return withLock(worktreeId, async () => {
      const current = byWorktree.get(worktreeId);
      if (
        current !== undefined &&
        current.userId === userId &&
        current.projectId === projectId &&
        (current.state === 'starting' || current.state === 'ready')
      ) {
        return view(current);
      }
      const origin = options.origin(worktreeId);
      const place = await options.place(userId, projectId, worktreeId);
      // a failed one of this worktree: nothing of it runs
      if (current !== undefined) forget(current);
      lastSerial += 1;
      const launchId = randomBytes(16).toString('hex');
      const editor: Editor = {
        serial: lastSerial,
        launchId,
        userId,
        projectId,
        worktreeId,
        state: 'starting',
        reason: null,
        origin,
        url: `${origin}/${launchId}/`,
        abort: new AbortController(),
        starting: Promise.resolve(),
        running: null,
        windows: new Set(),
      };
      byWorktree.set(worktreeId, editor);
      byLaunch.set(launchId, editor);
      bySerial.set(editor.serial, editor);
      editor.starting = start(editor, place);
      return view(editor);
    });
  };

  const stopOne = async (worktreeId: number, reason: string): Promise<void> =>
    withLock(worktreeId, async () => {
      const editor = byWorktree.get(worktreeId);
      if (editor !== undefined) await halt(editor, reason);
    });

  return {
    open,
    statusOf: (userId, projectId, worktreeId) => view(ownEditor(userId, projectId, worktreeId)),
    readyLaunch: (userId, projectId, worktreeId) => {
      const editor = ownEditor(userId, projectId, worktreeId);
      if (editor.state !== 'ready') {
        throw new EditorError('That editor is not ready', 'conflict');
      }
      return { launchId: editor.launchId, url: editor.url };
    },
    stop: async (userId, projectId, worktreeId) => {
      const editor = ownEditor(userId, projectId, worktreeId);
      await withLock(worktreeId, async () => halt(editor, 'Stopped by its owner'));
      return view(editor);
    },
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
    stopWorktreeEditor: stopOne,
    stopAll: async (reason) => {
      await Promise.all([...byWorktree.keys()].map(async (id) => stopOne(id, reason)));
    },
  };
};

const isDirectory = async (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

/*
 * Where the user's worktree `worktreeId` of project `projectId` is, for an editor: a worktree row
 * (migration 71, worktrees/store.ts) of that user in that project, live, with no removal under way
 * or begun, whose folder and the project's hub repository are both there. A project or worktree
 * that is not the user's answers as one that does not exist.
 */
export const placeOfWorktree = async (
  userId: number,
  projectId: number,
  worktreeId: number,
): Promise<Place> => {
  const project = await Project.findOne({ where: { id: projectId, userId }, attributes: ['id'] });
  if (project === null) throw new EditorError('No such project', 'notFound');
  const row = await Worktree.findOne({ where: { id: worktreeId, userId, projectId } });
  if (row === null) throw new EditorError('No such worktree in this project', 'notFound');
  if (!LIVE.includes(row.status) || row.removalReason !== null || isBeingRemoved(row.id)) {
    throw new EditorError('That worktree has been removed, or is being removed', 'conflict');
  }
  const gitDir = repoPath(projectId);
  const there =
    isWorktreePath(row.path) &&
    isRepoPath(gitDir) &&
    (await isDirectory(row.path)) &&
    (await isDirectory(gitDir));
  if (!there) {
    throw new EditorError(
      "That worktree's folder is gone; the hub's worktree clean-up deals with it",
      'conflict',
    );
  }
  return { path: row.path, gitDir, sessionId: row.sessionId };
};

// EDITOR_IDLE_MINUTES, a whole number of minutes from 1 up; unset or anything else is the default.
const readIdleMinutes = (): number => {
  const minutes = Number(Bun.env['EDITOR_IDLE_MINUTES']);
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : DEFAULT_IDLE_MINUTES;
};

const SET_IT =
  'set it to a host name the browser resolves to the proxy, such as http://editor.localhost:3300';

/*
 * EDITOR_PUBLIC_ORIGIN: the base every editor's origin is made from (worktreeOrigin), the editor
 * proxy's scheme, host and port as the owner's browser reaches it (compose.yml publishes the
 * proxy's port on loopback and sets it). Browsers resolve every name under `localhost` to loopback
 * by themselves, so the default base needs no DNS and no hosts entry, and a tunnel of the proxy's
 * one port carries every worktree's origin. The base's host has to take a label in front, so an IP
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
    return `EDITOR_PUBLIC_ORIGIN names an IP address, which can't give each worktree's editor a host name of its own, so the hub can't open an editor; ${SET_IT}`;
  }
  return url;
};

// The origin of worktree `worktreeId`'s editor: the base's scheme, `w<worktreeId>.` and the base's
// host and port (none when it is the scheme's default, as a browser's Host header leaves it).
// Lowercase, as the URL parser leaves a host.
const worktreeOrigin = (base: URL, worktreeId: number): string =>
  `${base.protocol}//w${worktreeId}.${base.host}`;

const originOfWorktree = (worktreeId: number): string => {
  const base = readEditorBase();
  if (typeof base === 'string') throw new EditorError(base, 'conflict');
  return worktreeOrigin(base, worktreeId);
};

let instance: Editors | null = null;

// The hub's one registry.
export const editors = (): Editors => {
  instance ??= createEditors({
    launch: launchEditor,
    clock: realClock,
    idleMinutes: readIdleMinutes,
    place: placeOfWorktree,
    origin: originOfWorktree,
    publish: (userId, row) => {
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'editor', row });
    },
  });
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

// A deleted project's editor data (its extensions), once its editors have stopped.
export const removeProjectEditorData = async (projectId: number): Promise<void> =>
  removeTree(projectEditorData(projectId));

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
