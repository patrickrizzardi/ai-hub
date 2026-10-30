import type { SessionEvent } from '@shared/validation/SessionEvent';
import type { SessionTreeEntry, SessionView, StaleItem } from '@shared/validation/Session';
import type { FlowMessage } from '@shared/validation/Socket';
import type { Transcript, TranscriptMessage } from '@shared/validation/Transcript';

/*
 * The session contracts as they arrive over HTTP and the socket. The session schemas already
 * declare their times as ISO strings, so none needs the library's `Wire` mapping.
 */
export type { FlowMessage, SessionEvent, SessionTreeEntry, SessionView, StaleItem };
export type { Transcript, TranscriptMessage };
