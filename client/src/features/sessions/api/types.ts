import type { SessionEvent } from '@shared/validation/SessionEvent';
import type {
  HandoverReceiver,
  ObserverView,
  HandoverReceivers,
  SessionBulkRetireResult,
  SessionTreeEntry,
  SessionView,
} from '@shared/validation/Session';
import type { FlowMessage } from '@shared/validation/Socket';
import type {
  Sender,
  Transcript,
  TranscriptEntry,
  TranscriptMessage,
  TranscriptToolResult,
  TranscriptToolUse,
} from '@shared/validation/Transcript';

/*
 * The session contracts as they arrive over HTTP and the socket. The session schemas already
 * declare their times as ISO strings, so none needs the library's `Wire` mapping.
 */
export type {
  FlowMessage,
  HandoverReceiver,
  ObserverView,
  HandoverReceivers,
  SessionBulkRetireResult,
  SessionEvent,
  SessionTreeEntry,
  SessionView,
};
export type {
  Sender,
  Transcript,
  TranscriptEntry,
  TranscriptMessage,
  TranscriptToolResult,
  TranscriptToolUse,
};
