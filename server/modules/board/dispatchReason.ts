import { TurnError } from '../claude';
import { ImageError } from '../images';
import { LibraryError } from '../library';
import { BoardError } from './errors';

export const dispatchReasonOf = (error: unknown, doing: string): string => {
  if (
    error instanceof LibraryError ||
    error instanceof TurnError ||
    error instanceof ImageError ||
    error instanceof BoardError
  ) {
    return error.message;
  }
  console.error(`${doing} failed`, error);
  return 'Something went wrong';
};
