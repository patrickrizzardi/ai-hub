import { expect, test } from 'bun:test';
import type { EditorView } from '../../../shared/validation/Editor';
import { fakeClock } from '../../test/fakeClock';
import { createEditors } from './editors';
import { noPresence } from './presence/presenceFeed';
import type { RunningEditor } from './launch';

/*
 * The idle stop (editors.ts): an editor whose windows are all closed for the idle timeout is
 * stopped, and one with a window open never is. The launch (a third-party process in a sandbox) is
 * a stand-in that is ready at once and records its stop; the clock is a fake one. A lost stop
 * leaves a sandbox running the project's code, its services leased, for good; a wrong one kills
 * the editor under the owner.
 */

const IDLE_MINUTES = 30;
const IDLE_MS = IDLE_MINUTES * 60_000;
const PROJECT = 7;
const USER = 3;

// lets the editors' promise chains (the start, the keeper's timer start, a stop's lock) run
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

type Step = 'open window' | 'close window' | 'half idle' | 'full idle';

const run = async (steps: ReadonlyArray<Step>): Promise<{ stopped: boolean; last: EditorView }> => {
  const clock = fakeClock();
  let stopped = false;
  const pushed: Array<EditorView> = [];
  let launchId = '';
  const editors = createEditors({
    presence: noPresence,
    clock,
    idleMinutes: () => IDLE_MINUTES,
    origin: () => 'http://editor.test',
    place: async () =>
      Promise.resolve({
        gitDir: '/r',
        roots: [{ worktreeId: 11, path: '/w', branch: 'main', ownerWorktree: true }],
      }),
    writeWorkspace: async () => Promise.resolve(),
    publish: (_, view) => {
      pushed.push(view);
    },
    launch: async (launch): Promise<RunningEditor> => {
      ({ launchId } = launch);
      const ended = Promise.withResolvers<string>();
      return Promise.resolve({
        socket: '/s',
        ended: ended.promise,
        stop: async () => {
          stopped = true;
          ended.resolve('stopped');
          return Promise.resolve();
        },
      });
    },
  });
  await editors.open(USER, PROJECT);
  await settle();
  const windows: Array<() => void> = [];
  for (const step of steps) {
    if (step === 'open window') {
      const end = editors.windowOpened(launchId, () => undefined);
      if (end === null) throw new Error('the window was refused');
      windows.push(end);
    } else if (step === 'close window') {
      windows.shift()?.();
    } else {
      clock.advance(step === 'half idle' ? IDLE_MS / 2 : IDLE_MS);
    }
    await settle();
  }
  const last = pushed.at(-1);
  if (last === undefined) throw new Error('nothing was pushed');
  return { stopped, last };
};

test.each<[string, ReadonlyArray<Step>, boolean]>([
  ['ready and never opened is stopped (bug: the timer not armed at ready)', ['full idle'], true],
  [
    'with a window open past the timeout runs on (bug: the timer firing through an open window)',
    ['open window', 'full idle', 'full idle'],
    false,
  ],
  [
    'is stopped once its last window closed (bug: the timer not re-armed when the last window closes)',
    ['open window', 'full idle', 'close window', 'full idle'],
    true,
  ],
  [
    "runs on when a window opens before the timeout runs out (bug: a closed window's timer not cancelled by the next one opening)",
    ['open window', 'close window', 'half idle', 'open window', 'half idle', 'half idle'],
    false,
  ],
])('High: an editor %s', async (_, steps, stops) => {
  const { stopped, last } = await run(steps);
  expect(stopped).toBe(stops);
  expect(last.state).toBe(stops ? 'stopped' : 'ready');
  if (stops) expect(last.reason).toBe(`Stopped after ${IDLE_MINUTES} minutes with no window open`);
});
