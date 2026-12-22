import type { PagePoint, PageShape } from './geometry';
import type { NoticeSpec } from './noticeSpec';

export const UNDO_SECONDS = 10;

export type ChangeKind = 'edit' | 'delete' | 'undelete';

export type Failure = 'signin' | 'deleted' | 'off' | 'failed';

export interface EditBody {
  comment?: string;
  shape?: PageShape;
}

export const failureOf = (status: number, type: string): Failure => {
  if (type === 'opaqueredirect' || status === 401) {
    return 'signin';
  }
  if (status === 404) {
    return 'off';
  }
  return status === 409 ? 'deleted' : 'failed';
};

export const withAnchor = (shape: PageShape, anchor: PagePoint | null): PageShape =>
  anchor === null ? shape : { ...shape, anchor };

export const editBodyOf = (
  current: string,
  typed: string,
  redrawn: PageShape | null,
): EditBody | null => {
  const comment = typed.trim();
  const body: EditBody = {};
  if (comment !== current.trim()) {
    body.comment = comment;
  }
  if (redrawn !== null) {
    body.shape = redrawn;
  }
  return Object.keys(body).length === 0 ? null : body;
};

export const clockOf = (isoTime: string): string => {
  const moment = new Date(isoTime);
  return `${String(moment.getHours()).padStart(2, '0')}:${String(moment.getMinutes()).padStart(2, '0')}`;
};

export const editedLabel = (editedAt: string | null, editedByOwner: boolean): string | null => {
  if (editedAt === null || Number.isNaN(Date.parse(editedAt))) {
    return null;
  }
  return `${editedByOwner ? 'Edited by Owner' : 'Edited'} ${clockOf(editedAt)}`;
};

export const secondsLeftOf = (deadlineMs: number, nowMs: number): number =>
  Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));

export const noticeOf = (
  failure: Failure,
  doing: 'save' | 'delete',
  action: { retry: () => void; copyText: string; signInHref: string; reason: string | null },
): NoticeSpec => {
  const saving = doing === 'save';
  const kept = saving ? 'Your edit is still here.' : 'The mark is still there.';
  if (failure === 'signin') {
    return {
      tone: 'warn',
      icon: 'warn',
      lead: 'Your sign-in ended.',
      text: saving
        ? 'Sign in again in a new tab, then save. Your edit stays here.'
        : 'Sign in again in a new tab, then delete. The mark is still there.',
      action: { label: 'Sign in again', href: action.signInHref },
    };
  }
  if (failure === 'deleted' && saving) {
    return {
      tone: 'crit',
      icon: 'x',
      lead: 'Can’t save.',
      text: 'This mark was deleted while you were editing. Copy your text to add it as a new mark.',
      action: { label: 'Copy text', copyText: action.copyText },
    };
  }
  if (failure === 'off') {
    return {
      tone: 'crit',
      icon: 'warn',
      lead: saving ? 'Not saved.' : 'Not deleted.',
      text: 'The owner turned off adding marks, so marks can’t be changed now.',
      action: null,
    };
  }
  return {
    tone: 'crit',
    icon: 'warn',
    lead: saving ? 'Not saved.' : 'Not deleted.',
    text: `${action.reason ?? 'The hub didn’t answer.'} ${kept}`,
    action: { label: 'Try again', run: action.retry },
  };
};
