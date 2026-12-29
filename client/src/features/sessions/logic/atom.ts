import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';
import type { SessionQuestionView } from '@shared/validation/SessionQuestion';
import type { WalkthroughView } from '@shared/validation/Walkthrough';

import type { CutState } from './live';
import type { ToolCall } from './tools';
import type { WalkthroughDisplay } from './walkthroughPlacement';

export interface Atom {
  readonly key: string;
  readonly index?: number;
  readonly id?: string;
  readonly ms: number | null;
  readonly anchor?: number | undefined;
  readonly body:
    | {
        kind: 'user';
        text: string;
        images: ReadonlyArray<SessionImage>;
        files: ReadonlyArray<SessionFile>;
        who: string;
        whoTip: string;
        undelivered: boolean;
        midTurn?: boolean;
      }
    | { kind: 'say'; text: string; cut: CutState | null; synthetic?: true }
    | { kind: 'image'; image: SessionImage }
    | { kind: 'file'; file: SessionFile }
    | { kind: 'question'; question: SessionQuestionView }
    | { kind: 'walkthrough'; view: WalkthroughView; display: WalkthroughDisplay }
    | { kind: 'tool'; call: ToolCall }
    | { kind: 'stats'; durationMs: number; tokens: number; finalText: string }
    | { kind: 'thinking'; text: string; seconds?: number }
    | { kind: 'notice'; tone: 'warn' | 'info'; text: string };
}
