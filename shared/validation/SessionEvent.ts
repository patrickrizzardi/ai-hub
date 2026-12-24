import type { SessionFile } from './SessionFile';
import type { SessionImage } from './SessionImage';
import type { ToolResult, ToolTyping, ToolUse } from './ToolEvent';
import type { Sender } from './Transcript';

/*
 * Everything a running session sends to its websocket, discriminated on `type`.
 *
 * thinking, answer  live text deltas, in stream order. `block` numbers the thinking or answer block
 *                   within the turn, counting up from 0 across every API call: a delta carrying a
 *                   new `block` starts a new block, so the text of two blocks never runs together
 *                   (an answer, a tool call, then another answer arrive as blocks n and n + 1)
 * blockSnapshot   a block of the running turn as it stands when a connection subscribes: one event
 *                   for every thinking or answer block of the turn that has sent text, oldest first
 *                   (`kind` thinking or answer, `block` as on the deltas), the blocks that already
 *                   closed whole and the one still being written (`open` true) last. The saved
 *                   transcript holds a block only some time after it ends, so a page that opens in
 *                   between would otherwise show it nowhere. Sent to the subscribing connection
 *                   alone, never published to the channel, in the same tick as the join, so the
 *                   deltas that follow continue the open block's text with nothing missing and
 *                   nothing repeated. A client sets that block's text to `text` (starting the block
 *                   if it holds none), where a delta appends, and treats a block it shows that is
 *                   also in the saved transcript as one block (the page's merge, storedCopies.ts).
 *                   The text is what the block's deltas sent, scrubbed the same way, nothing more.
 *                   Not sent for a block that has sent no text yet, nor for a session whose turn is
 *                   not running. A new type: a client that does not know it ignores the frame and
 *                   shows the turn from the first delta after its subscription as before; one that
 *                   knew the first form (no `open`, the open block alone) still replaces each block
 *                   by its text
 * context          context fill: tokens used, the model's window, used/max * 100. Sent after every
 *                   API call while the turn runs, and once more after the result is stored
 * cost              in USD: this turn's spend, and the session's total summed from its usage rows
 * messageDelivered  a message reached the model: one passed to the running turn's send(), `id`
 *                   being the id send() returned, or the turn's first message as the turn starts,
 *                   `id` being the id the turn gave it (after the ones it carries, each by its own
 *                   id). `text` and `from` are the message's words and sender as a reloaded
 *                   transcript gives them (Transcript.ts), so a page that did not send it can show
 *                   it at once: set for a message that is one text (every message but one that
 *                   carries others, such as an interrupt's or a resume's), absent otherwise.
 *                   `startsTurn` is true when the CLI began the message as a turn of its own after
 *                   the run's result (a message pushed in the turn's last moments, claude/execute.ts
 *                   readStream), which a reloaded transcript stores as a message that starts a
 *                   turn; absent for one taken into the running turn at a tool boundary
 * rulesInjected     the hub appended relevance-triggered rules to the user's message before handing
 *                   it to the agent (sessions/relevance.ts), each by id and name, so a UI can show
 *                   them apart from what the user typed. `delivery` says whether the message
 *                   started a turn ('newTurn') or went into the running one ('midTurn'). Sent right
 *                   after the message is handed over, before the turn's own events for it
 * turnNotice       something happened in the turn that its result does not say, for a UI to show
 *                   next to the answer. `kind` classifierStop: the CLI's safety classifier stopped
 *                   a request, so the answer may be incomplete, and the CLI may have carried on
 *                   with a fallback model. `kind` modelChanged: the turn's usage names a model
 *                   other than the one the agent asked for (and no classifier stop explains it).
 *                   `kind` stalled: the hub's stall watchdog stopped the run, because nothing
 *                   arrived from the agent for the stallSeconds setting while no tool call was
 *                   open (claude/runWatch.ts); both model fields are null.
 *                   `requestedModel` and `actualModel` are the model ids as the CLI names them
 *                   (for a stop that fell back to another model, the one it fell back to is
 *                   `actualModel`), null where unknown; `message` is a short fixed sentence that
 *                   is safe to show. At most one about models per turn, sent after cost and before
 *                   turnEnd, then a cacheMiss one, and a stalled one last. A stalled run the hub
 *                   had to kill has no cost or turnEnd: its stalled notice comes right before its
 *                   error.
 *                   `kind` cacheMiss: a request of the run read less from the prompt cache than
 *                   the session's previous request on that model had cached, by more than the
 *                   cacheMissTokens setting, and nothing explains it (claude/cacheMiss.ts). At
 *                   most one per run, about its first such request: `actualModel` is that
 *                   request's model, `requestedModel` is null, and `message` carries the token
 *                   numbers and the session id (numbers and ids only, still safe to show). Each
 *                   request's numbers are at GET /api/v1/sessions/:id/requests
 *                   `kind` usageUnrecorded: the usage of one or more results the CLI ran after the
 *                   turn's own (the drain) could not be recorded, after retries for a database
 *                   failure (claude/drainUsage.ts). The turn still ends normally with its reply;
 *                   `message` names the result uuids, and the session's cost reads low by them.
 *                   Both model fields are null. Sent after any cacheMiss one
 * nudge            the hub's run nudge or context nudge (claude/runWatch.ts) reached the model: it
 *                   began the hub message at its next tool boundary. `kind` run: the run has been
 *                   going a long time; `kind` context: its context has grown large. `text` is the
 *                   hub's wording without its wrapper, as a reloaded transcript shows it (fromHub).
 *                   Sent once per run at most for kind run and once per session for kind context
 *                   (sessions.contextNudgedAt), when the nudge is delivered, not when it is
 *                   sent; the agent usually wraps up with a checklist right after. Other hub
 *                   messages (a wake-up, an answer) send no event
 * turnInterrupted   a message sent with `interrupt` stopped the running turn (sessions/dispatch.ts).
 *                   Sent after that turn's turnEnd (cancelled true) and before any event of the
 *                   turn the message starts. Text the stopped turn streamed is discarded: the model
 *                   never sees an answer it did not finish. A plain cancel sends no turnInterrupted
 * turnEnd           the run's results are persisted, each with its own usage rows. A run is the
 *                   turn's own result and, when a message was pushed as it ended and the CLI ran
 *                   it as a turn of its own, that turn's result after it. resultUuid is the last
 *                   result's, the one `isError` and `terminalReason` are read from, except that
 *                   any errored result makes the turn an error and gives its terminalReason (a
 *                   later clean one does not hide it). `cancelled` is true when the turn was
 *                   stopped by cancel(), or when any result of the run was a stop (isError is then
 *                   false, even if an earlier result of the run errored) and `terminalReason` is
 *                   the SDK's reason for the stop, null when it reports none. `undelivered` lists the ids of send() messages the model never
 *                   received, for the caller to start a new turn with. `durationMs` is the
 *                   run's wall-clock time as the SDK measured it, its results' added up;
 *                   `inputTokens` and `outputTokens` are what the model read and wrote in the run,
 *                   all its results, API calls and models together: input counts uncached,
 *                   cache-read and cache-written tokens alike. The turn's cost is on its own `cost` event
 * toolUse, toolResult  a tool call of the main conversation and its answer (ToolEvent.ts, which
 *                   documents the fields). toolUse goes out twice: as the model begins writing the
 *                   call, with the label its name alone makes and the hub's clock as `startedAt`,
 *                   then again under the same `id` once the CLI hands over the whole call, before
 *                   it runs, with its full label and the CLI's time; a client keeps one row per
 *                   `id`. A call's input can take the model tens of seconds to write (a long
 *                   dispatch brief), and the first announcement is what shows it working on it.
 *                   toolResult goes out when the answer comes back, before the model goes on.
 *                   A reloaded transcript (Transcript.ts) returns the same two entries with the same
 *                   values, so a client that reloads shows what the live view showed. A call stopped
 *                   by a cancel or an interrupt ends with the toolResult the CLI writes for the stop
 *                   (ok false), or with none when the run was killed
 * toolTyping        what the model is typing into a call while it writes the call's input: the end
 *                   of the string field it is in the middle of (ToolEvent.ts), for the call `id`.
 *                   Sent between the two toolUse announcements, at most four times a second, each
 *                   one replacing the last, so a client shows the latest and a dropped frame costs
 *                   nothing. The whole toolUse that follows ends it; so does the call's toolResult
 *                   (a call stopped mid-typing has only a result). Text typed in the last quarter
 *                   second before the pause is not sent until the model types again, or the whole
 *                   call lands. Not stored: a reloaded transcript has none
 * imageAdded        an image joined the session (SessionImage.ts): the agent shared one, or a message
 *                   that carried the user's images was accepted, one event per image with its
 *                   messageId set. A client adds it to the session's image list from
 *                   GET /api/v1/sessions/:id/images, by id, so one already held is replaced. Sent
 *                   whether or not a turn is running; an agent's image is sent when its share_image
 *                   call stores it, before that call's toolResult
 * fileAdded         a file joined the session (SessionFile.ts): a message that carried the user's files
 *                   was accepted, one event per file with its messageId set. A client adds it to the
 *                   session's file list from GET /api/v1/sessions/:id/files, by id, so one already
 *                   held is replaced. Sent whether or not a turn is running. A file the agent
 *                   shared (source `agent`, messageId null) is sent too, when its share_file call
 *                   stores it, before that call's toolResult: it is in no message, so a
 *                   client adds it to the files list (which lists it) and shows it in the
 *                   transcript by its `file` entry (Transcript.ts), never in a message.
 * error             the turn failed before or without a result and nothing was persisted for it;
 *                   `message` is safe to show a user
 *
 * Every turn ends with exactly one terminal event, turnEnd or error, never both and never neither.
 * After the result is stored the final context (absent if the turn ended before any API call),
 * cost, turnNotice (when there is one) and turnEnd are sent, in that order.
 *
 * Every event carries the `sessionId` it belongs to, since one connection can follow several
 * sessions. SessionEventBody is an event before the runner stamps that id on it.
 */
export type SessionEventBody =
  | { type: 'thinking'; block: number; text: string }
  | { type: 'answer'; block: number; text: string }
  | {
      type: 'blockSnapshot';
      kind: 'thinking' | 'answer';
      block: number;
      text: string;
      open: boolean;
    }
  | { type: 'context'; used: number; max: number; percent: number }
  | { type: 'cost'; turnUsd: number; totalUsd: number }
  | { type: 'messageDelivered'; id: string; text?: string; from?: Sender; startsTurn?: true }
  | {
      type: 'rulesInjected';
      rules: Array<{ id: number; name: string }>;
      delivery: 'newTurn' | 'midTurn';
    }
  | {
      type: 'turnNotice';
      kind: 'classifierStop' | 'modelChanged' | 'stalled' | 'cacheMiss' | 'usageUnrecorded';
      requestedModel: string | null;
      actualModel: string | null;
      message: string;
    }
  | {
      type: 'turnEnd';
      resultUuid: string;
      isError: boolean;
      cancelled: boolean;
      terminalReason: string | null;
      undelivered: Array<string>;
      durationMs: number;
      inputTokens: number;
      outputTokens: number;
    }
  | ToolUse
  | ToolResult
  | ToolTyping
  | { type: 'nudge'; kind: 'run' | 'context'; text: string }
  | { type: 'turnInterrupted' }
  | { type: 'imageAdded'; image: SessionImage }
  | { type: 'fileAdded'; file: SessionFile }
  | { type: 'error'; message: string };

export type SessionEvent = SessionEventBody & { sessionId: string };
