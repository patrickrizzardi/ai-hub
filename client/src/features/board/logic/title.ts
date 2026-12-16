import { BoardTitleSchema } from '@shared/validation/Board';
import * as v from 'valibot';

export type TitleCheck =
  | { readonly valid: true; readonly title: string }
  | { readonly valid: false; readonly message: string };

export const checkBoardTitle = (typed: string): TitleCheck => {
  const parsed = v.safeParse(BoardTitleSchema, typed);
  return parsed.success
    ? { valid: true, title: parsed.output }
    : { valid: false, message: parsed.issues[0].message };
};
