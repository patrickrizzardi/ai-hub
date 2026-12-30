import { BOARD_TITLE_MAX } from '../../shared/validation/Board';

export const clipped = (text: string, max = BOARD_TITLE_MAX): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export const cutAfter = (text: string, kept: number, marker = '…'): string =>
  text.length > kept ? `${text.slice(0, kept)}${marker}` : text;
