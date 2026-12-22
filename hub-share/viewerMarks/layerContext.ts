import { makeElement } from './dom';
import { openGuestKeeper } from './guestStorage';
import type { StorageLike } from './guestStorage';
import type { PagePoint } from './geometry';
import type { LayerContext, LayerFrames, MarksSetting } from './types';

const browserStorage = (): StorageLike | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const must = <Wanted extends Element>(selector: string): Wanted => {
  const found = document.querySelector<Wanted>(selector);
  if (found === null) {
    throw new Error(`The marks layer needs ${selector} in the page`);
  }
  return found;
};

const collectFrames = (): LayerFrames => {
  const iframes = [...document.querySelectorAll<HTMLIFrameElement>('.frames iframe')];
  const tabLinks = [...document.querySelectorAll<HTMLAnchorElement>('.tabs a.t')];
  return {
    iframes,
    drawable: iframes.map((frame) => frame.dataset['scripted'] === '1'),
    tabLinks,
    names: iframes.map((frame, order) => tabLinks[order]?.textContent.trim() ?? frame.title),
    scrolls: iframes.map(() => ({ x: 0, y: 0 })),
    anchors: iframes.map(() => new Map<number, PagePoint>()),
    reported: iframes.map(() => false),
  };
};

const buildToggle = (before: HTMLElement): { toggle: HTMLButtonElement; count: HTMLElement } => {
  const toggle = makeElement('button', 'mk-toggle', null, null) as HTMLButtonElement;
  toggle.type = 'button';
  toggle.setAttribute('aria-pressed', 'true');
  makeElement('span', '', 'Marks', toggle);
  const count = makeElement('span', 'ct', null, toggle);
  before.before(toggle);
  return { toggle, count };
};

export const createLayerContext = (): LayerContext => {
  const address = /^\/([se])\/([A-Za-z0-9_-]{22})/u.exec(location.pathname);
  if (address === null) {
    throw new Error('The marks layer runs only on a share page');
  }
  const { body } = document;
  const who = must<HTMLElement>('.ro');
  const { toggle, count } = buildToggle(who);
  const setting: MarksSetting = body.dataset['marks'] === 'write' ? 'write' : 'read';
  return {
    elements: {
      stage: must<HTMLElement>('.stage'),
      framesBox: must<HTMLElement>('.frames'),
      ink: must<SVGSVGElement>('svg.ink'),
      panel: must<HTMLElement>('.panel'),
      toolsRow: must<HTMLElement>('.tools'),
      who,
      toggle,
      toggleCount: count,
    },
    frames: collectFrames(),
    state: {
      setting,
      marksOn: true,
      tool: 'interact',
      listed: [],
      load: 'loading',
      selectedKey: null,
      savedKey: null,
      savedTimer: 0,
      removed: false,
      draft: null,
      editing: null,
      undo: null,
      rowProblem: null,
      stroke: null,
      nextRequest: 1,
      toolbar: null,
    },
    actions: {
      render: () => undefined,
      selectMark: () => undefined,
      goToFrame: () => undefined,
      reload: () => undefined,
    },
    limits: {
      nativeWidth: 1280,
      nativeHeight: 720,
      pointsMax: 500,
      strokeStep: 3,
      savedShownMs: 4000,
      elementWaitMs: 1000,
      scrollMarginX: 200,
      scrollMarginY: 150,
      popoverWidth: 336,
    },
    marksAddress: `/${address[1]}/${address[2]}/marks`,
    myEmail: body.dataset['email'] ?? '',
    identity: body.dataset['identity'] === 'guest' ? 'guest' : 'verified',
    guest: openGuestKeeper(browserStorage(), (bytes) => crypto.getRandomValues(bytes)),
    publicLink: address[1] === 's',
    startedWrite: setting === 'write',
    version: Number(body.dataset['version'] ?? '1'),
    viewOnlyNodes: [...who.childNodes].map((node) => node.cloneNode(true)),
    waiting: new Map(),
  };
};
