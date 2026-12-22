import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { GlidingCursor } from './glidingCursor';
import { VIEWPORT } from './limits';

export class TakeVideo {
  private constructor(
    private readonly page: Page,
    readonly path: string,
    private readonly cursor: GlidingCursor,
  ) {}

  static async start(page: Page, folder: string): Promise<TakeVideo> {
    const path = join(folder, 'take.webm');
    await page.screencast.start({ path, size: VIEWPORT });
    const cursor = await GlidingCursor.install(page);
    return new TakeVideo(page, path, cursor);
  }

  async glideTo(target: Locator): Promise<void> {
    await this.cursor.glideTo(target);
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
