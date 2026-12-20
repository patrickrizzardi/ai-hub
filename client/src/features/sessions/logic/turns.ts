import type { Entry, Part } from './transcript';
import { isFromOwner } from './transcript';
import { isOpen } from './tools';
import { previewOf } from './present';

export type Segment =
  | { readonly kind: 'owner'; readonly entries: ReadonlyArray<Entry> }
  | { readonly kind: 'hub'; readonly entries: ReadonlyArray<Entry> };

export const segmentsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Segment> => {
  const segments: Array<{ kind: 'owner' | 'hub'; entries: Array<Entry> }> = [];
  for (const entry of entries) {
    const current = segments.at(-1);
    if (entry.kind === 'user' && isFromOwner(entry)) {
      segments.push({ kind: 'owner', entries: [entry] });
    } else if (entry.kind === 'user' && !entry.midTurn) {
      segments.push({ kind: 'hub', entries: [entry] });
    } else if (current === undefined) {
      segments.push({ kind: 'owner', entries: [entry] });
    } else {
      current.entries.push(entry);
    }
  }
  return segments;
};

type TurnState = 'done' | 'running' | 'failed' | 'stopped';

export interface TurnSummary {
  readonly from: string;
  readonly fromHub: boolean;
  readonly startedAt?: number | undefined;
  readonly tools: number;
  readonly preview: string;
  readonly state: TurnState;
  readonly step?: string | undefined;
  readonly failure?: string | undefined;
}

const senderLabel = /^Message from /;

const partsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Part> =>
  entries.flatMap((entry) => (entry.kind === 'agent' ? entry.parts : []));

const lastWords = (parts: ReadonlyArray<Part>): string => {
  const words = [...parts]
    .reverse()
    .find((part) => part.kind === 'final' || part.kind === 'interim');
  return words === undefined ? '' : previewOf(words.text);
};

const stateOf = (parts: ReadonlyArray<Part>, running: boolean): TurnState => {
  if (running) {
    return 'running';
  }
  if (parts.some((part) => part.kind === 'notice' && part.tone === 'warn')) {
    return 'failed';
  }
  return parts.some((part) => part.kind === 'cut' && part.cut === 'stopped') ? 'stopped' : 'done';
};

export const summaryOf = (segment: Segment, running: boolean): TurnSummary => {
  const [starter] = segment.entries;
  const message = starter?.kind === 'user' ? starter : undefined;
  const parts = partsOf(segment.entries);
  const who = message?.who ?? 'Hub';
  const failure = parts.find((part) => part.kind === 'notice' && part.tone === 'warn');
  const openCall = running
    ? [...parts].reverse().find((part) => part.kind === 'tool' && isOpen(part.call, true))
    : undefined;
  const step = openCall?.kind === 'tool' ? openCall.call.label : undefined;
  const tools = parts.filter((part) => part.kind === 'tool' || part.kind === 'dispatch').length;
  const reply = lastWords(parts);
  return {
    from: who.replace(senderLabel, ''),
    fromHub: who === 'Hub',
    startedAt: message?.sentAt,
    tools,
    preview: reply === '' ? previewOf(message?.text ?? '') : reply,
    state: stateOf(parts, running),
    ...(step === undefined ? {} : { step }),
    ...(failure?.kind === 'notice' ? { failure: failure.text } : {}),
  };
};
