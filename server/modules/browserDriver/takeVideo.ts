import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { VIEWPORT } from './limits';

const POINTER_STYLE = {
  title: 'display: none',
  highlight: 'outline: 2px solid rgba(30, 120, 255, 0.8); outline-offset: 2px',
} as const;
const POINTER_VISIBLE_MS = 800;

export class TakeVideo {
  private constructor(
    private readonly page: Page,
    readonly path: string,
  ) {}

  static async start(page: Page, folder: string): Promise<TakeVideo> {
    const path = join(folder, 'take.webm');
    await page.screencast.start({ path, size: VIEWPORT });
    await page.screencast.showActions({
      cursor: 'pointer',
      duration: POINTER_VISIBLE_MS,
      style: POINTER_STYLE,
    });
    return new TakeVideo(page, path);
  }

  async stop(): Promise<string> {
    await this.page.screencast.stop();
    return this.path;
  }

  async discard(): Promise<void> {
    await this.page.screencast.stop().catch(() => undefined);
    await rm(this.path, { force: true });
  }
}
