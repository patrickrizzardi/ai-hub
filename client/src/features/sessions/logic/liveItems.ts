import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import type { Sender } from '../api/types';
import type { ToolCall } from './tools';

/* What the live copy of a session holds (live.ts folds the socket's events into these). */

export interface LiveContext {
  readonly used: number;
  readonly max: number;
  readonly percent: number;
}

/** Streamed text of a turn that did not finish: stopped by a cancel or error, or discarded by an interrupt. */
export type CutState = 'stopped' | 'discarded';

export type LiveItem =
  | {
      kind: 'user';
      key: string;
      turn: number;
      text: string;
      /** The images the message carries; absent for one with none. */
      images?: ReadonlyArray<SessionImage>;
      /** The files (PDFs, text, Office documents) it carries; absent for one with none. */
      files?: ReadonlyArray<SessionFile>;
      at: number;
      /** The id the server gave the message in its `sent` ack; absent until the ack arrives. */
      id?: string;
      /** Who sent it, for a message this page did not send (another agent, the hub); absent for yours. */
      from?: Sender;
      midTurn?: true;
      /** The turn ended in an error, which stores nothing: the message never reached the agent. */
      undelivered?: boolean;
      anchor?: number;
    }
  | {
      kind: 'thinking';
      key: string;
      turn: number;
      block: number;
      text: string;
      startedAt: number;
      endedAt: number;
    }
  | {
      kind: 'answer';
      key: string;
      turn: number;
      block: number;
      text: string;
      at: number;
      cut: CutState | null;
      /** The transcript length when the turn was settled: the item sits before message `anchor`. */
      anchor?: number;
    }
  | {
      kind: 'notice';
      key: string;
      turn: number;
      tone: 'warn' | 'info';
      text: string;
      /** Not in the transcript, so it outlives `settle`. */
      keep: boolean;
      at: number;
      anchor?: number;
    }
  /** A tool call; its result is folded in by id when it arrives. */
  | { kind: 'tool'; key: string; turn: number; call: ToolCall }
  /** An image the agent shared, under the call that shared it; the transcript holds it once stored. */
  | { kind: 'image'; key: string; turn: number; image: SessionImage }
  /** A file the agent shared, under the call that shared it; the transcript holds it once stored. */
  | { kind: 'file'; key: string; turn: number; file: SessionFile }
  /** What a finished turn took, for the foot of its final answer; the transcript does not hold it. */
  | {
      kind: 'stats';
      key: string;
      turn: number;
      durationMs: number;
      tokens: number;
      /** The text of the turn's last answer block: the footer belongs to the answer with this text. */
      finalText: string;
      anchor?: number;
    };

/** A message you sent into a running turn, not yet handed to the agent. */
export interface QueuedItem {
  readonly key: string;
  readonly text: string;
  readonly images?: ReadonlyArray<SessionImage>;
  readonly files?: ReadonlyArray<SessionFile>;
  readonly at: number;
  /**
   * The id the server gave the message in its `sent` ack, which the `messageDelivered` that hands
   * it over carries. Absent until the ack arrives.
   */
  readonly id?: string;
  /** Force send was pressed for it: the interrupt that delivers it is on its way. */
  readonly interrupting: boolean;
  readonly forceClientId?: string | undefined;
}
