import type { UUID } from 'node:crypto';
import type { SessionEvent, SessionEventBody } from '../../../shared/validation/SessionEvent';
import type { PromptPart } from './platformPrompt';
import type { BlockStream, TurnBlock } from './blockStream';
import type { DrainReply } from './drainReply';
import type { ProjectSettings } from './settings';
import type { Message, TurnPrompt } from './turnInput';
import type { TurnControl } from './turnControl';
import type { ContextTracker } from './contextTracker';
import type { RunFailure } from './runError';
import type { RunWatch } from './runWatch';
import type { ModelWatch } from './turnNotice';
import type { RequestLog } from './requestLog';
import type { ToolTracker } from './toolEvents';
import type { TurnTokens, UsageTracker } from './usage';

export interface SessionRef {
  userId: number;
  id: string;
  resume?: boolean;
}

export interface LiveSession extends SessionRef {
  accountId: number;
}

export interface TurnResult {
  blocks: Array<TurnBlock>;
  resultUuid: string;
  isError: boolean;
  failure: RunFailure | null;
  cancelled: boolean;
  terminalReason: string | null;
  turnUsd: number;
  totalUsd: number;
  tokens: TurnTokens;
  durationMs: number;
  contextUsed: number | null;
  contextMax: number;
  undelivered: Array<{ id: string; text: Message }>;
  unopened?: { id: string; prompt: TurnPrompt; carried: Array<string> };
  systemPrompt: Array<PromptPart>;
  stalled: boolean;
  contextNudgeTokens: number;
  contextNudged: boolean;
}

export type Emit = (event: SessionEventBody) => void;

export interface ExecuteExtras {
  emit: (event: SessionEvent) => void;
  settings?: Partial<ProjectSettings>;
  carried?: Array<string>;
  runId?: string;
  openingId?: UUID;
  holdNudge?: (message: string) => boolean;
}

export interface Turn {
  send: (message: Message, id?: UUID) => string | null;
  cancel: () => void;
  cancelAsked?: () => boolean;
  pending?: () => number;
  blockSnapshots?: () => Array<SessionEvent>;
  done: Promise<TurnResult>;
}

export interface HubNudge {
  kind: 'run' | 'context';
  text: string;
  level?: number;
}

export interface TurnRun {
  session: LiveSession;
  runId: string;
  emit: Emit;
  stream: BlockStream;
  context: ContextTracker;
  control: TurnControl;
  pending: Map<string, Message>;
  systemPrompt: Array<PromptPart>;
  models: ModelWatch;
  requests: RequestLog;
  opening: { id: string; carried: Array<string> } | null;
  watch: RunWatch;
  tools: ToolTracker;
  hubSent: Map<string, HubNudge>;
  stalled: () => boolean;
  nudgesTaken: Set<HubNudge['kind']>;
  contextNudgeTokens: number;
  closeInput: () => void;
  aborted: () => boolean;
  record: UsageTracker['record'];
  drain: DrainReply;
  nudgeBegun: (nudge: HubNudge) => void;
}
