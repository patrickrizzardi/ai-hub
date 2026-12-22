import { assertNever } from '@/lib/assertNever';

import type { RowIdentity } from './messageKey';

const toolCallKey = (callId: string): string => `tool-${callId}`;
const questionKey = (questionId: string): string => `question-${questionId}`;
const sharedImageKey = (imageId: string): string => `image-${imageId}`;
const sharedFileKey = (fileId: string): string => `file-${fileId}`;

interface IdentifiedAtom {
  readonly key: string;
  readonly id?: string | undefined;
  readonly body:
    | { readonly kind: 'user' | 'stats' | 'notice' }
    | { readonly kind: 'thinking'; readonly text: string }
    | { readonly kind: 'say'; readonly text: string; readonly cut: string | null }
    | { readonly kind: 'tool'; readonly call: { readonly id: string } }
    | { readonly kind: 'question'; readonly question: { readonly id: string } }
    | { readonly kind: 'walkthrough' }
    | { readonly kind: 'image'; readonly image: { readonly id: string } }
    | { readonly kind: 'file'; readonly file: { readonly id: string } };
}

export const identityOf = ({ body, key, id }: IdentifiedAtom): RowIdentity => {
  switch (body.kind) {
    case 'user':
      return { role: 'message', id };
    case 'thinking':
      return body.text.trim() === '' ? { role: 'other' } : { role: 'block', kind: 'thinking' };
    case 'say':
      return body.cut !== null || body.text.trim() === ''
        ? { role: 'other' }
        : { role: 'block', kind: 'say' };
    case 'tool':
      return key.startsWith('card-')
        ? { role: 'other' }
        : { role: 'named', key: toolCallKey(body.call.id) };
    case 'question':
      return { role: 'named', key: questionKey(body.question.id) };
    case 'walkthrough':
      return { role: 'named', key };
    case 'image':
      return { role: 'named', key: sharedImageKey(body.image.id) };
    case 'file':
      return { role: 'named', key: sharedFileKey(body.file.id) };
    case 'stats':
    case 'notice':
      return { role: 'other' };
    default:
      return assertNever(body);
  }
};
