import type { Locator, Page } from 'playwright-core';
import { VIEWPORT } from './limits';

interface Point {
  x: number;
  y: number;
}

interface PageCursor {
  place: (x: number, y: number) => void;
  glide: (from: Point, to: Point, durationMs: number) => Promise<void>;
}

type PageGlobal = Record<string, PageCursor | undefined>;

const CURSOR_HANDLE = '__hubProofCursor';
const CURSOR_START_POINT: Point = { x: VIEWPORT.width / 2, y: VIEWPORT.height - 4 };
const GLIDE_MIN_MS = 300;
const GLIDE_MAX_MS = 800;
const GLIDE_MS_PER_PIXEL = 0.6;
const PRESS_PAUSE_MS = 180;

const CURSOR_SCRIPT = `(() => {
  if (window !== window.top || window.${CURSOR_HANDLE}) return;
  const SVG = 'http://www.w3.org/2000/svg';
  let host = null;
  let arrow = null;
  let ring = null;
  let placed = null;
  const mount = () => {
    if (host !== null && host.isConnected) return;
    if (document.documentElement === null) return;
    if (host === null) {
      host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.setAttribute('inert', '');
      host.setAttribute(
        'style',
        'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; ' +
          'overflow: visible; pointer-events: none; z-index: 2147483647;'
      );
      const root = host.attachShadow({ mode: 'closed' });
      arrow = document.createElementNS(SVG, 'svg');
      arrow.setAttribute('width', '24');
      arrow.setAttribute('height', '34');
      arrow.setAttribute('viewBox', '0 0 24 34');
      arrow.style.cssText =
        'position: absolute; left: 0; top: 0; overflow: visible; opacity: 0; ' +
        'filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));';
      const shape = document.createElementNS(SVG, 'path');
      shape.setAttribute('d', 'M1 1 L1 25 L7 19.5 L11.5 30 L15.5 28.3 L11.2 18 L19.5 18 Z');
      shape.setAttribute('fill', '#ffffff');
      shape.setAttribute('stroke', '#111111');
      shape.setAttribute('stroke-width', '1.6');
      shape.setAttribute('stroke-linejoin', 'round');
      arrow.appendChild(shape);
      ring = document.createElement('div');
      ring.style.cssText =
        'position: absolute; left: -16px; top: -16px; width: 32px; height: 32px; ' +
        'box-sizing: border-box; border-radius: 50%; border: 3px solid rgba(40, 150, 255, 0.95); ' +
        'opacity: 0;';
      root.append(ring, arrow);
    }
    document.documentElement.appendChild(host);
  };
  const setAt = (x, y) => {
    mount();
    placed = { x, y };
    arrow.style.opacity = '1';
    arrow.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
    ring.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
  };
  const handle = {
    place: (x, y) => {
      if (placed === null) setAt(x, y);
      else mount();
    },
    glide: async (fromPoint, toPoint, durationMs) => {
      mount();
      if (placed === null) setAt(fromPoint.x, fromPoint.y);
      const from = placed;
      const toX = toPoint.x;
      const toY = toPoint.y;
      const frames = (x, y) => [{ transform: 'translate(' + x + 'px, ' + y + 'px)' }];
      const travel = arrow.animate([...frames(from.x, from.y), ...frames(toX, toY)], {
        duration: durationMs,
        easing: 'cubic-bezier(0.45, 0, 0.2, 1)',
        fill: 'forwards',
      });
      await travel.finished;
      setAt(toX, toY);
      travel.cancel();
      ring.animate(
        [
          { transform: 'translate(' + toX + 'px, ' + toY + 'px) scale(0.3)', opacity: 0.95 },
          { transform: 'translate(' + toX + 'px, ' + toY + 'px) scale(1.6)', opacity: 0 },
        ],
        { duration: 420, easing: 'ease-out' }
      );
    },
  };
  Object.defineProperty(window, '${CURSOR_HANDLE}', { value: handle });
})()`;

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const glideMs = (from: Point, to: Point): number =>
  Math.min(
    GLIDE_MAX_MS,
    Math.max(GLIDE_MIN_MS, Math.hypot(to.x - from.x, to.y - from.y) * GLIDE_MS_PER_PIXEL),
  );

export class GlidingCursor {
  private point: Point = CURSOR_START_POINT;

  private constructor(private readonly page: Page) {}

  static async install(page: Page): Promise<GlidingCursor> {
    const cursor = new GlidingCursor(page);
    await page.addInitScript({ content: CURSOR_SCRIPT });
    await page.evaluate(CURSOR_SCRIPT);
    page.on('domcontentloaded', () => {
      cursor.replace().catch((error: unknown) => {
        console.error('Placing the proof video cursor on the new page failed', error);
      });
    });
    await cursor.replace();
    return cursor;
  }

  private async replace(): Promise<void> {
    await this.page.evaluate(
      ({ x, y, handle }) => {
        (globalThis as unknown as PageGlobal)[handle]?.place(x, y);
      },
      { ...this.point, handle: CURSOR_HANDLE },
    );
  }

  async glideTo(target: Locator): Promise<void> {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (box === null) throw new Error('The element has no box on the page to move the cursor to');
    const destination = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const from = this.point;
    await this.page.evaluate(
      async ({ from: start, to, durationMs, handle }) => {
        const cursor = (globalThis as unknown as PageGlobal)[handle];
        if (cursor === undefined) throw new Error('The proof video cursor is not on the page');
        await cursor.glide(start, to, durationMs);
      },
      { from, to: destination, durationMs: glideMs(from, destination), handle: CURSOR_HANDLE },
    );
    this.point = destination;
    await sleep(PRESS_PAUSE_MS);
  }
}
