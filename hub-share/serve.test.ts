import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccessVerifier } from './access';
import {
  AUDIENCE,
  TEAM_DOMAIN,
  newSigningKey,
  signToken,
  startCertsServer,
  validClaims,
} from './accessTestKit';
import type { CertsServer } from './accessTestKit';
import { createShareHandler } from './serve';
import type { ShareSnapshot } from './snapshot';
import { createHash } from 'node:crypto';
import { VIEWER_SCRIPT, splitLabels } from './viewer';
import { FRAME_REPORTER_SCRIPT, MARK_LAYER_SCRIPT } from './viewerScripts';

const PUBLIC_ID = 'PPPPPPPPPPPPPPPPPPPPPP';
const EMAIL_ID = 'EEEEEEEEEEEEEEEEEEEEEE';
const EXPIRED_ID = 'XXXXXXXXXXXXXXXXXXXXXX';
const MANY_ID = 'MMMMMMMMMMMMMMMMMMMMMM';
const BAND_PUBLIC_ID = 'BBBBBBBBBBBBBBBBBBBBBB';
const BAND_EMAIL_ID = 'CCCCCCCCCCCCCCCCCCCCCC';
const TITLE_ID = 'TTTTTTTTTTTTTTTTTTTTTT';
const POLICY = "default-src 'none'; script-src 'unsafe-inline'";

const snapshot = (
  fields: Partial<ShareSnapshot> & Pick<ShareSnapshot, 'linkId'>,
): ShareSnapshot => ({
  format: 1,
  access: 'public',
  emails: [],
  expiresAt: null,
  title: 'A title',
  artifactVersion: 1,
  versionMode: null,
  frames: [
    { frameId: null, label: 'Page', contentSecurityPolicy: POLICY, html: '<p>frozen page</p>' },
  ],
  marks: { setting: 'hidden', items: [] },
  ...fields,
});

const signing = newSigningKey('key-1');
let directory = '';
let certs: CertsServer;
let handler: ReturnType<typeof createShareHandler>;
let handlerWithoutAccess: ReturnType<typeof createShareHandler>;

const save = async (value: ShareSnapshot): Promise<void> => {
  await writeFile(join(directory, `${value.linkId}.json`), JSON.stringify(value));
};

const get = async (
  path: string,
  headers: Record<string, string> = {},
  serve = handler,
): Promise<Response> => serve(new Request(`http://share.test${path}`, { headers }));

const accessHeader = (email: string): Record<string, string> => ({
  'cf-access-jwt-assertion': signToken(signing, validClaims(email)),
});

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hub-share-test-'));
  certs = startCertsServer([signing]);
  await save(snapshot({ linkId: PUBLIC_ID }));
  await save(snapshot({ linkId: EMAIL_ID, access: 'email', emails: ['ann@example.co'] }));
  await save(
    snapshot({ linkId: EXPIRED_ID, expiresAt: new Date(Date.now() - 1000).toISOString() }),
  );
  await save(
    snapshot({
      linkId: MANY_ID,
      frames: [
        { frameId: null, label: 'One <b>', contentSecurityPolicy: POLICY, html: '<p>first</p>' },
        { frameId: null, label: 'Two', contentSecurityPolicy: POLICY, html: '<p>second</p>' },
      ],
    }),
  );
  await save(snapshot({ linkId: TITLE_ID, title: '<script>alert(1)</script>' }));
  handler = createShareHandler({
    dataDirectory: directory,
    verifier: createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: certs.url,
    }),
  });
  handlerWithoutAccess = createShareHandler({ dataDirectory: directory, verifier: null });
});

afterAll(async () => {
  certs.stop();
  await rm(directory, { recursive: true, force: true });
});

describe('High: a share is served only to who it was made for', () => {
  test('a public share is framed at /s and its page is served sandboxed under its own policy', async () => {
    const shell = await get(`/s/${PUBLIC_ID}`);
    expect(shell.status).toBe(200);
    const shellText = await shell.text();
    expect(shellText).toContain(`sandbox="allow-scripts" src="/s/${PUBLIC_ID}/1/frame"`);
    expect(shellText).not.toContain('frozen page');
    const response = await get(`/s/${PUBLIC_ID}/1/frame`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<p>frozen page</p>');
    expect(response.headers.get('content-security-policy')).toBe(
      `${POLICY}; sandbox allow-scripts`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('an email share refuses a request with no token (401), its page too', async () => {
    expect((await get(`/e/${EMAIL_ID}`)).status).toBe(401);
    expect((await get(`/e/${EMAIL_ID}/1/frame`)).status).toBe(401);
  });

  test('an email share refuses a signed-in email that is not on its list (403)', async () => {
    for (const path of [`/e/${EMAIL_ID}`, `/e/${EMAIL_ID}/1/frame`]) {
      const response = await get(path, accessHeader('mallory@example.co'));
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain('frozen page');
    }
  });

  test('an email share serves an email on its list, whatever the case', async () => {
    const response = await get(`/e/${EMAIL_ID}/1/frame`, accessHeader('Ann@Example.CO'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<p>frozen page</p>');
    expect((await get(`/e/${EMAIL_ID}`, accessHeader('Ann@Example.CO'))).status).toBe(200);
  });

  test('an email share answers 503 when Access is not set up', async () => {
    expect(
      (await get(`/e/${EMAIL_ID}`, accessHeader('ann@example.co'), handlerWithoutAccess)).status,
    ).toBe(503);
  });

  test('a share answers only under the path of its own mode', async () => {
    expect((await get(`/e/${PUBLIC_ID}`)).status).toBe(404);
    expect((await get(`/s/${EMAIL_ID}`, accessHeader('ann@example.co'))).status).toBe(404);
  });

  test('an expired share, an unknown id and a path that is not a link are 404', async () => {
    for (const path of [
      `/s/${EXPIRED_ID}`,
      '/s/ZZZZZZZZZZZZZZZZZZZZZZ',
      '/s/short',
      '/s/../etc/passwd',
      `/s/${PUBLIC_ID}/0/x`,
      `/s/${PUBLIC_ID}/2`,
      `/s/${PUBLIC_ID}/2/frame`,
      '/',
    ]) {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(await response.text()).toContain('This link doesn’t work');
    }
  });

  test('only GET and HEAD are served', async () => {
    const response = await handler(
      new Request(`http://share.test/s/${PUBLIC_ID}`, { method: 'POST' }),
    );
    expect(response.status).toBe(405);
  });
});

describe('Medium: the viewer page', () => {
  test('frames each page under a bar with the title, escaped, and tabs only for several frames', async () => {
    const many = await (await get(`/s/${MANY_ID}`)).text();
    expect(many).toContain('View only');
    expect(many).toContain('aria-label="Pages"');
    expect(many).toContain(`href="/s/${MANY_ID}/2"`);
    expect(many).toContain('One &lt;b&gt;');
    const second = await (await get(`/s/${MANY_ID}/2`)).text();
    expect(second).toContain(`aria-current="page" href="/s/${MANY_ID}/2"`);
    expect(await (await get(`/s/${MANY_ID}/2/frame`)).text()).toBe('<p>second</p>');
    expect((await get(`/s/${MANY_ID}/3`)).status).toBe(404);
    const single = await (await get(`/s/${PUBLIC_ID}`)).text();
    expect(single).not.toContain('aria-label="Pages"');
  });

  test('every frame loads with the page, sandboxed, and only the chosen one shows', async () => {
    const second = await (await get(`/s/${MANY_ID}/2`)).text();
    expect(second).toContain(
      `<iframe title="One &lt;b&gt;" sandbox="allow-scripts" src="/s/${MANY_ID}/1/frame"></iframe>`,
    );
    expect(second).toContain(
      `<iframe class="on" title="Two" sandbox="allow-scripts" src="/s/${MANY_ID}/2/frame"></iframe>`,
    );
    expect(await (await get(`/s/${MANY_ID}/2/frame`)).text()).toBe('<p>second</p>');
  });

  test('the viewer policy lets only the viewer script run, by its hash, and a lone frame carries none', async () => {
    const many = await get(`/s/${MANY_ID}`);
    const policy = many.headers.get('content-security-policy') ?? '';
    const hash = createHash('sha256').update(VIEWER_SCRIPT).digest('base64');
    expect(policy).toContain(`script-src 'sha256-${hash}';`);
    expect(policy).not.toContain('unsafe-inline; ');
    expect(policy.match(/script-src/gu)).toHaveLength(1);
    expect(policy).not.toContain('sandbox');
    const scripts = (await many.text()).match(/<script>(.*?)<\/script>/gsu) ?? [];
    expect(scripts).toEqual([`<script>${VIEWER_SCRIPT}</script>`]);
    expect(await (await get(`/s/${PUBLIC_ID}`)).text()).not.toContain('<script');
  });

  test('the band says who can open the link: Public for a link, Private for an email list, with its version and expiry', async () => {
    await save(
      snapshot({
        linkId: BAND_PUBLIC_ID,
        artifactVersion: 18,
        versionMode: 'latest',
        expiresAt: '2099-12-28T18:40:00.000Z',
      }),
    );
    await save(
      snapshot({
        linkId: BAND_EMAIL_ID,
        access: 'email',
        emails: ['ann@example.co'],
        artifactVersion: 3,
        versionMode: 'pinned',
      }),
    );
    const publicPage = await (await get(`/s/${BAND_PUBLIC_ID}`)).text();
    expect(publicPage).toContain('class="band public"');
    expect(publicPage).toContain(
      'Anyone with the link can open latest (v18), no sign-in · expires Mon 28 Dec, 18:40 UTC',
    );
    expect(publicPage).toContain('Anyone with the link · latest (v18) · until Mon 28 Dec');
    const emailPage = await (
      await get(`/e/${BAND_EMAIL_ID}`, accessHeader('ann@example.co'))
    ).text();
    expect(emailPage).toContain('class="band private"');
    expect(emailPage).toContain(
      'Shared privately: only the people it was sent to can open v3, after signing in with their email · never expires',
    );
    expect(emailPage).toContain('Invited emails only · v3 · no expiry');
    const olderSnapshotPage = await (await get(`/s/${PUBLIC_ID}`)).text();
    expect(olderSnapshotPage).toContain('can open v1, no sign-in');
    expect(publicPage).not.toContain('<script');
  });

  test('a title with markup is shown as text', async () => {
    const page = await (await get(`/s/${TITLE_ID}`)).text();
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(page).not.toContain('<script>alert(1)</script>');
  });
});

describe('High: how frame labels read as tabs', () => {
  test('a shared prefix up to " — " is shown once and a leading letter is set apart', () => {
    expect(splitLabels(['Pause all — A: top bar', 'Pause all — B: header'])).toEqual({
      lead: 'Pause all —',
      names: ['A: top bar', 'B: header'],
    });
    expect(splitLabels(['One', 'Two'])).toEqual({ lead: '', names: ['One', 'Two'] });
    expect(splitLabels(['Pause — A', 'Other — B'])).toEqual({
      lead: '',
      names: ['Pause — A', 'Other — B'],
    });
    expect(splitLabels(['Only — one'])).toEqual({ lead: '', names: ['Only — one'] });
  });
});

interface PageWindow {
  document: {
    body: { innerHTML: string };
    querySelector: (selector: string) => unknown;
    querySelectorAll: (selector: string) => ArrayLike<PageElement>;
  };
  location: { pathname: string };
  history: { back: () => void; forward: () => void; pushState: (...args: Array<unknown>) => void };
  MouseEvent: new (type: string, init: object) => unknown;
  eval: (code: string) => unknown;
  happyDOM: { waitUntilComplete: () => Promise<void> };
}
interface PageElement {
  getAttribute: (name: string) => string | null;
  dispatchEvent: (event: unknown) => boolean;
}

describe('Medium: switching tabs in the viewer without a reload', () => {
  const page = (): PageWindow => (globalThis as unknown as { window: PageWindow }).window;
  const openViewer = async (path: string): Promise<PageWindow> => {
    const html = await (await get(path)).text();
    const window = page();
    window.history.pushState(null, '', path);
    window.document.body.innerHTML = html.slice(
      html.indexOf('<body>') + '<body>'.length,
      html.indexOf('</body>'),
    );
    window.eval(VIEWER_SCRIPT);
    return window;
  };
  const attributes = (window: PageWindow, selector: string, attribute: string): Array<string> =>
    Array.from(
      window.document.querySelectorAll(selector),
      (element) => element.getAttribute(attribute) ?? '',
    );
  const shown = (window: PageWindow): Array<string> =>
    attributes(window, '.frames iframe.on', 'src');
  const currentTabs = (window: PageWindow): Array<string> =>
    attributes(window, '.tabs a[aria-current="page"]', 'href');
  const click = (window: PageWindow, tab: number, init: object = {}): boolean => {
    const link = window.document.querySelectorAll('.tabs a.t')[tab];
    return (
      link?.dispatchEvent(
        new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }),
      ) ?? true
    );
  };

  test('a tab click shows its frame and sets the URL with no navigation, and back and forward follow', async () => {
    const window = await openViewer(`/s/${MANY_ID}`);
    const frameBefore = window.document.querySelector('.frames iframe');
    expect(shown(window)).toEqual([`/s/${MANY_ID}/1/frame`]);
    expect(click(window, 1)).toBe(false);
    expect(shown(window)).toEqual([`/s/${MANY_ID}/2/frame`]);
    expect(currentTabs(window)).toEqual([`/s/${MANY_ID}/2`]);
    expect(window.location.pathname).toBe(`/s/${MANY_ID}/2`);
    expect(window.document.querySelector('.frames iframe')).toBe(frameBefore);
    window.history.back();
    await window.happyDOM.waitUntilComplete();
    expect(window.location.pathname).toBe(`/s/${MANY_ID}`);
    expect(shown(window)).toEqual([`/s/${MANY_ID}/1/frame`]);
    expect(currentTabs(window)).toEqual([`/s/${MANY_ID}/1`]);
    window.history.forward();
    await window.happyDOM.waitUntilComplete();
    expect(shown(window)).toEqual([`/s/${MANY_ID}/2/frame`]);
  });

  test('a click that opens a link elsewhere (new tab, modifier key) is left to the browser', async () => {
    const window = await openViewer(`/s/${MANY_ID}`);
    expect(click(window, 1, { ctrlKey: true })).toBe(true);
    expect(click(window, 1, { button: 1 })).toBe(true);
    expect(shown(window)).toEqual([`/s/${MANY_ID}/1/frame`]);
  });
});

describe('High: the viewer page with marks on', () => {
  const BAKED_META = `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`;
  const SCRIPTED_HTML = `<!doctype html>${BAKED_META}<p>scripted page</p>`;
  const marksSnapshot = (
    linkId: string,
    setting: 'hidden' | 'read' | 'write',
    html = SCRIPTED_HTML,
  ): ShareSnapshot =>
    snapshot({
      linkId,
      access: 'email',
      emails: ['ann@example.co'],
      marks: { setting, items: [] },
      frames: [{ frameId: 'frame-1', label: 'Page', contentSecurityPolicy: POLICY, html }],
    });
  const READ_ID = 'RRRRRRRRRRRRRRRRRRRRRR';
  const WRITE_ID = 'WWWWWWWWWWWWWWWWWWWWWW';
  const OFF_ID = 'OOOOOOOOOOOOOOOOOOOOOO';
  const PLAIN_ID = 'LLLLLLLLLLLLLLLLLLLLLL';

  beforeAll(async () => {
    await save(marksSnapshot(READ_ID, 'read'));
    await save(marksSnapshot(WRITE_ID, 'write'));
    await save(marksSnapshot(OFF_ID, 'hidden'));
    await save(marksSnapshot(PLAIN_ID, 'read', '<p>no baked policy</p>'));
  });

  test('a page with marks allows its two scripts by hash and its own origin for posting, and a hidden one allows neither', async () => {
    const read = await get(`/e/${READ_ID}`, accessHeader('ann@example.co'));
    const policy = read.headers.get('content-security-policy') ?? '';
    const hash = createHash('sha256').update(MARK_LAYER_SCRIPT).digest('base64');
    expect(policy).toContain(`'sha256-${hash}'`);
    expect(policy).toContain("connect-src 'self'");
    expect(policy).not.toContain('unsafe-inline; ');
    const scripts = (await read.text()).match(/<script>(.*?)<\/script>/gsu) ?? [];
    expect(scripts).toEqual([`<script>${MARK_LAYER_SCRIPT}</script>`]);

    const hidden = await get(`/e/${OFF_ID}`, accessHeader('ann@example.co'));
    expect(hidden.headers.get('content-security-policy')).not.toContain('connect-src');
    const hiddenText = await hidden.text();
    expect(hiddenText).not.toContain('data-marks');
    expect(hiddenText).not.toContain('<script');
  });

  test('the page carries the setting and version, and the viewer email only for add', async () => {
    const read = await (await get(`/e/${READ_ID}`, accessHeader('ann@example.co'))).text();
    expect(read).toContain('data-marks="read" data-version="1"');
    expect(read).not.toContain('data-email');
    const write = await (await get(`/e/${WRITE_ID}`, accessHeader('Ann@Example.co'))).text();
    expect(write).toContain('data-marks="write"');
    expect(write).toContain('data-email="ann@example.co"');
  });

  test('the frame reporter is added to a scripted frame only when marks are on, and never to a frame with no baked policy', async () => {
    const scripted = await (
      await get(`/e/${READ_ID}/1/frame`, accessHeader('ann@example.co'))
    ).text();
    expect(scripted).toContain(`${BAKED_META}<script>${FRAME_REPORTER_SCRIPT}</script>`);
    const off = await (await get(`/e/${OFF_ID}/1/frame`, accessHeader('ann@example.co'))).text();
    expect(off).toBe(SCRIPTED_HTML);
    const plain = await (
      await get(`/e/${PLAIN_ID}/1/frame`, accessHeader('ann@example.co'))
    ).text();
    expect(plain).toBe('<p>no baked policy</p>');
    const shell = await (await get(`/e/${READ_ID}`, accessHeader('ann@example.co'))).text();
    expect(shell).toContain('data-scripted="1"');
    const plainShell = await (await get(`/e/${PLAIN_ID}`, accessHeader('ann@example.co'))).text();
    expect(plainShell).not.toContain('data-scripted');
  });
});

describe('Medium: a signed-in viewer draws and comments on an email share that allows adding', () => {
  const DRAW_ID = 'DDDDDDDDDDDDDDDDDDDDDD';
  const SCRIPTED = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><p>page</p>`;
  interface Sent {
    readonly method: string;
    readonly body: Record<string, unknown> | null;
  }
  interface DrawNode {
    textContent: string;
    value: string;
    setAttribute: (name: string, value: string) => void;
    dispatchEvent: (event: unknown) => boolean;
    click: () => void;
  }
  interface DrawWindow {
    document: {
      body: DrawNode & { innerHTML: string };
      querySelector: (selector: string) => DrawNode | null;
      querySelectorAll: (selector: string) => ArrayLike<DrawNode>;
      dispatchEvent: (event: unknown) => boolean;
    };
    history: { pushState: (...args: Array<unknown>) => void };
    KeyboardEvent: new (type: string, init: object) => unknown;
    PointerEvent: new (type: string, init: object) => unknown;
    fetch: unknown;
    eval: (code: string) => unknown;
    happyDOM: { waitUntilComplete: () => Promise<void> };
  }
  const outsideMark = {
    source: 'external',
    author: 'verified',
    authorName: 'dana.kowalski',
    mine: false,
    email: 'dana.kowalski@northwind-legal.com',
    number: null,
    frame: 1,
    shape: {
      type: 'circle',
      points: [
        { x: 10, y: 10 },
        { x: 90, y: 60 },
      ],
    },
    comment: 'Too tight',
  };

  beforeAll(async () => {
    await save(
      snapshot({
        linkId: DRAW_ID,
        access: 'email',
        emails: ['ann@example.co'],
        marks: { setting: 'write', items: [] },
        frames: [
          { frameId: 'frame-1', label: 'Page', contentSecurityPolicy: POLICY, html: SCRIPTED },
        ],
      }),
    );
  });

  const settle = async (window: DrawWindow): Promise<void> => {
    await window.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  test('a pin saved with a comment is posted as the server reads it, and another viewer mark lists with their email', async () => {
    const html = await (await get(`/e/${DRAW_ID}`, accessHeader('ann@example.co'))).text();
    const window = (globalThis as unknown as { window: DrawWindow }).window;
    const sent: Array<Sent> = [];
    window.fetch = async (_address: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? 'GET';
      sent.push({ method, body: init?.body === undefined ? null : JSON.parse(init.body) });
      return method === 'POST'
        ? new Response('{}', { status: 201 })
        : new Response(JSON.stringify({ setting: 'write', marks: [outsideMark] }), {
            status: 200,
          });
    };
    window.history.pushState(null, '', `/e/${DRAW_ID}`);
    window.document.body.innerHTML = html.slice(html.indexOf('<body'), html.indexOf('</body>'));
    const bodyTag = /<body([^>]*)>/u.exec(html)?.[1] ?? '';
    for (const [, name, value] of bodyTag.matchAll(/([\w-]+)="([^"]*)"/gu)) {
      window.document.body.setAttribute(name ?? '', value ?? '');
    }
    window.eval(/<script>(.*?)<\/script>/su.exec(html)?.[1] ?? '');
    await settle(window);

    expect(window.document.body.textContent).toContain('dana.kowalski@northwind-legal.com');

    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'c' }));
    const ink = window.document.querySelector('svg.ink');
    for (const type of ['pointerdown', 'pointerup']) {
      ink?.dispatchEvent(
        new window.PointerEvent(type, { bubbles: true, button: 0, clientX: 30, clientY: 40 }),
      );
    }
    await settle(window);

    const field = window.document.querySelector('textarea');
    expect(field).not.toBeNull();
    if (field !== null) {
      field.value = 'Move this up';
    }
    Array.from(window.document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Save mark')
      ?.click();
    await settle(window);

    const posted = sent.find((request) => request.method === 'POST');
    expect(posted?.body).toMatchObject({
      frame: 1,
      shape: { type: 'pin' },
      comment: 'Move this up',
    });
    expect(sent.filter((request) => request.method === 'GET').length).toBeGreaterThanOrEqual(2);
  });
});

describe('Medium: a visitor with no sign-in types a name once on a public share that allows adding', () => {
  const GUEST_PAGE_ID = 'FFFFFFFFFFFFFFFFFFFFFF';
  const SCRIPTED = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><p>page</p>`;
  interface Request {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body: Record<string, unknown> | null;
  }
  interface Node {
    textContent: string;
    value: string;
    id: string;
    dispatchEvent: (event: unknown) => boolean;
    click: () => void;
  }
  interface Page {
    document: {
      body: { innerHTML: string; setAttribute: (name: string, value: string) => void };
      querySelector: (selector: string) => Node | null;
      querySelectorAll: (selector: string) => ArrayLike<Node>;
      dispatchEvent: (event: unknown) => boolean;
    };
    history: { pushState: (...args: Array<unknown>) => void };
    localStorage: { getItem: (key: string) => string | null; clear: () => void };
    KeyboardEvent: new (type: string, init: object) => unknown;
    PointerEvent: new (type: string, init: object) => unknown;
    fetch: unknown;
    eval: (code: string) => unknown;
    happyDOM: { waitUntilComplete: () => Promise<void> };
  }
  const otherVisitorsMark = {
    source: 'external',
    author: 'verified',
    authorName: 'd…@northwind-legal.com',
    mine: false,
    email: null,
    number: null,
    frame: 1,
    shape: {
      type: 'circle',
      points: [
        { x: 10, y: 10 },
        { x: 90, y: 60 },
      ],
    },
    comment: 'Too tight',
  };

  beforeAll(async () => {
    await save(
      snapshot({
        linkId: GUEST_PAGE_ID,
        marks: { setting: 'write', items: [] },
        frames: [
          { frameId: 'frame-1', label: 'Page', contentSecurityPolicy: POLICY, html: SCRIPTED },
        ],
      }),
    );
  });

  const settle = async (page: Page): Promise<void> => {
    await page.happyDOM.waitUntilComplete();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  const openPage = async (): Promise<{ page: Page; requests: Array<Request> }> => {
    const html = await (await get(`/s/${GUEST_PAGE_ID}`)).text();
    const page = (globalThis as unknown as { window: Page }).window;
    const requests: Array<Request> = [];
    page.fetch = async (
      _address: string,
      init?: { method?: string; headers?: object; body?: string },
    ) => {
      const method = init?.method ?? 'GET';
      requests.push({
        method,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body === undefined ? null : JSON.parse(init.body),
      });
      return method === 'POST'
        ? new Response('{}', { status: 201 })
        : new Response(JSON.stringify({ setting: 'write', marks: [otherVisitorsMark] }), {
            status: 200,
          });
    };
    page.history.pushState(null, '', `/s/${GUEST_PAGE_ID}`);
    page.document.body.innerHTML = html.slice(html.indexOf('<body'), html.indexOf('</body>'));
    const bodyTag = /<body([^>]*)>/u.exec(html)?.[1] ?? '';
    for (const [, name, value] of bodyTag.matchAll(/([\w-]+)="([^"]*)"/gu)) {
      page.document.body.setAttribute(name ?? '', value ?? '');
    }
    page.eval(/<script>(.*?)<\/script>/su.exec(html)?.[1] ?? '');
    await settle(page);
    return { page, requests };
  };

  const drawPin = async (page: Page): Promise<void> => {
    page.document.dispatchEvent(new page.KeyboardEvent('keydown', { bubbles: true, key: 'c' }));
    for (const type of ['pointerdown', 'pointerup']) {
      page.document
        .querySelector('svg.ink')
        ?.dispatchEvent(
          new page.PointerEvent(type, { bubbles: true, button: 0, clientX: 30, clientY: 40 }),
        );
    }
    await settle(page);
  };

  const saveMark = async (page: Page, comment: string, name: string | null): Promise<void> => {
    const nameField = page.document.querySelector('input[id^="guest-name"]');
    if (nameField !== null && name !== null) nameField.value = name;
    const field = page.document.querySelector('textarea');
    if (field !== null) field.value = comment;
    Array.from(page.document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Save mark')
      ?.click();
    await settle(page);
  };

  test('High: the name is asked once, the guest id travels on every request, and another visitor shows as a short address', async () => {
    const { page, requests } = await openPage();
    page.localStorage.clear();
    const shown = page.document.body.innerHTML;
    expect(shown).toContain('Not signed in');
    expect(shown).toContain('d…@northwind-legal.com');
    expect(shown).not.toContain('dana');

    await drawPin(page);
    await saveMark(page, 'Move this up', '   ');
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
    expect(page.document.querySelector('.fld .err')).not.toBeNull();

    await saveMark(page, 'Move this up', 'Ross  Mackay');
    const first = requests.find((request) => request.method === 'POST');
    expect(first?.body).toMatchObject({
      frame: 1,
      comment: 'Move this up',
      guestName: 'Ross Mackay',
    });
    const guestId = first?.headers['X-Guest-Id'] ?? '';
    expect(guestId).toMatch(/^[A-Za-z0-9_-]{22,64}$/u);
    expect(requests.every((request) => request.headers['X-Guest-Id'] === guestId)).toBe(true);
    expect(page.localStorage.getItem('hubShareGuestName')).toBe('Ross Mackay');
    expect(page.document.body.innerHTML).toContain('Marking as');

    await drawPin(page);
    expect(page.document.querySelector('input[id^="guest-name"]')).toBeNull();
    await saveMark(page, 'And this', null);
    const second = requests.filter((request) => request.method === 'POST')[1];
    expect(second?.body).toMatchObject({ comment: 'And this', guestName: 'Ross Mackay' });
    expect(second?.headers['X-Guest-Id']).toBe(guestId);
  });
});
