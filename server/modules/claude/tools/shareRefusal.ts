import { basename } from 'node:path';
import { HubToolError, failure, toolText } from './contract';
import type { ToolText } from './contract';

const SHARE_REFUSED_PREFIX = 'Share refused: ';

const NAME_MAX = 255;

export const refusedShare = (path: string, error: unknown): ToolText =>
  error instanceof HubToolError
    ? toolText(
        `${SHARE_REFUSED_PREFIX}${basename(path).slice(0, NAME_MAX)} · ${error.message}`,
        true,
      )
    : failure('Share refused', error);
