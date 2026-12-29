import * as v from 'valibot';
import { ControlsScopeSchema } from './AgentControls';
import type { ControlsPreview } from './AgentControls';
import type { RowUpdatedMessage } from './RowUpdated';
import type { SessionEvent } from './SessionEvent';
import { ATTACHMENTS_PER_MESSAGE } from './SessionFile';
import { IMAGES_PER_MESSAGE } from './SessionImage';
import { LiveUnwatchSchema, LiveWatchSchema } from './LiveWork';
import { ResourceUnwatchSchema, ResourceWatchSchema } from './ResourceUsage';
import type { ResourceUsageMessage, ResourceWatchingMessage } from './ResourceUsage';
import { StuckOnSchema } from './Walkthrough';
import type {
  CollisionsMessage,
  LiveWatchingMessage,
  PresenceMessage,
  WorktreeLiveMessage,
} from './LiveWork';

const SessionIdSchema = v.pipe(v.string(), v.uuid());
const ScopeKeySchema = v.pipe(v.string(), v.minLength(1), v.maxLength(100));
const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const CLIENT_ID_MAX = 100;
export const ClientIdSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(CLIENT_ID_MAX));
// The text of one message to a session, as the chat sends it; a lesson sent to an agent
// (Lesson.ts LessonSendSchema) is held to the same limit.
export const MessageTextSchema = v.pipe(v.string(), v.trim(), v.maxLength(100_000));

/*
 * The most session ids one subscribe may carry. A client following more sends several subscribes
 * of at most this many each, so a tree of several hundred sessions costs a handful of frames
 * against the connection's message rate limit (server/transport/ws/options.ts), never one each.
 */
export const SUBSCRIBE_BATCH_MAX = 100;

const SendEntries = {
  type: v.literal('send'),
  sessionId: v.optional(SessionIdSchema),
  agentId: v.optional(IdSchema),
  projectId: v.optional(IdSchema),
  skipRelevance: v.optional(v.boolean()),
  clientId: v.optional(ClientIdSchema),
  artifactId: v.optional(SessionIdSchema),
  walkthroughStuck: v.optional(StuckOnSchema),
  imageIds: v.optional(
    v.pipe(
      v.array(SessionIdSchema),
      v.maxLength(IMAGES_PER_MESSAGE),
      v.checkItems((id, index, ids) => ids.indexOf(id) === index, 'An image can be attached once'),
    ),
  ),
  fileIds: v.optional(
    v.pipe(
      v.array(SessionIdSchema),
      v.maxLength(ATTACHMENTS_PER_MESSAGE),
      v.checkItems((id, index, ids) => ids.indexOf(id) === index, 'A file can be attached once'),
    ),
  ),
};

// Text may be empty only with interrupt true, images, files or an artifactId (checked on
// ClientMessageSchema): an interrupt carries what is queued, and an artifact send is its marks alone.
const SendSchema = v.variant('interrupt', [
  v.object({ ...SendEntries, interrupt: v.literal(true), text: v.optional(MessageTextSchema) }),
  v.object({
    ...SendEntries,
    interrupt: v.optional(v.literal(false)),
    text: MessageTextSchema,
  }),
]);

/*
 * What a client sends on the session socket (/api/v1/ws), one JSON object per frame, tagged by
 * `type`:
 *
 * send       a message to an agent. With no sessionId it starts a new session of agentId (required
 *            then) in projectId, or, with no projectId, a session with no project: it runs in an
 *            empty scratch folder of its own that is removed after each run, its view has projectId
 *            null and noProject true (Session.ts), and it cannot consult an agent. With a sessionId
 *            it continues that session, with the agent it was started with and in the project its
 *            row names: the one it started in, unless its agent has moved it with change_project
 *            (agentId and projectId are ignored).
 *            The connection follows the session from then on. skipRelevance true sends the
 *            message without asking the relevance picker for rules (sessions/relevance.ts), for a
 *            continuation of the same task; absent or false, the picker runs. interrupt true, for
 *            a session whose turn is running, stops that turn's current step and delivers the
 *            message at once in a new turn, with the hub's note that the step was interrupted and
 *            any messages the stopped turn had not delivered yet (sessions/dispatch.ts); absent or
 *            false, the message waits for the running turn's next tool boundary. With no turn
 *            running it is an ordinary send.
 *            `text` may be absent or empty only with interrupt true: the interrupt then stops the
 *            step and carries the messages already sent into the turn and not yet taken (what a
 *            client shows as queued), behind the same note, and sends no message of its own, so
 *            nothing is delivered twice. It needs a sessionId, and it starts a new turn only when
 *            it has something to carry; stopping a step with nothing queued is a stop, with no
 *            note sent and no `sent` reply. Any other send without text, images or files is refused.
 *            `imageIds` attaches images to the message, at most IMAGES_PER_MESSAGE, each once:
 *            finished uploads of this session not yet sent with a message (SessionImage.ts).
 *            With images, `text` may be empty, and the message is the images alone. A send naming
 *            an image that is not such an upload is refused whole.
 *            `fileIds` attaches files the same way (SessionFile.ts): finished file uploads of this
 *            session not yet sent, each once; images and files together are at most
 *            ATTACHMENTS_PER_MESSAGE. A message may be files alone, with `text` empty.
 *            `artifactId` (an artifact's uuid, Artifact.ts; needs a sessionId; a session of the artifact's
 *            chat chain goes to the chain's newest, or starts a fresh one when it is retired,
 *            modules/sessions/artifactChat.ts) attaches every unsent
 *            mark of that artifact to the message: the hub appends them to the text the agent
 *            reads as structured text (modules/artifacts/format.ts) and marks them sent to this
 *            session, in one transaction; a message that is refused gives them back. An artifact
 *            that is not the user's, or no unsent marks, change nothing: no marks, no error for
 *            the second; the first is an `error`. The marks are listed grouped by frame label.
 *            With an `artifactId`, `text` may be empty: the message is the marks alone, and a send
 *            of empty text that finds no new, changed or deleted mark is refused with the `error`
 *            "Nothing new to send".
 *            `walkthroughStuck` ({ walkthroughId, stepKey }, Walkthrough.ts StuckOn; needs a sessionId) says
 *            the message is the owner's word that they are stuck on that step of a live walkthrough: the
 *            hub names the step in the words the agent reads and marks the step stuck once the message
 *            is accepted. `text` may be empty then. A step that is not the current one is an `error`.
 *            A send to a session with a question open (SessionQuestion.ts) that has text, no images or
 *            files and no interrupt does not go to the agent: its text answers that question, marked
 *            `typedInChat`, and the send is answered by a `sent` with a fresh `id` and a
 *            `messageDelivered` of that id carrying the text, with no turn started or fed. The
 *            question's `rowUpdated` carries the answer. A text too long for an answer is an `error`.
 *            Any send to the session also ends a hold the agent put on its question tools by filling
 *            discussFirst (ToolEvent.ts).
 *            Each accepted send with text, images or files is answered with one `sent` message (below), to
 *            this connection only.
 *            `clientId` (1 to CLIENT_ID_MAX characters, optional) is a label the client picks for
 *            the send, unique among the sends of its connection. The hub echoes it unchanged on
 *            the `sent` that answers the send and on the `error` that refuses it, also when the
 *            frame fails the schema and the clientId can still be read from it, so a client pairs
 *            each reply with its send by id, whatever order replies come in and whether or not the
 *            send, like an interrupt with no text, can be answered by a `sent`. A send without
 *            one is answered without one, and is paired by order (see `sent`).
 * cancel     stops the session's running turn; nothing happens when none is running
 * pause      pauses the session with the owner's hold (AgentControls.ts; only the owner releases it,
 *            by resume here, his per-agent Resume or Resume all): a turn that is running carries on to its closing reply, and after
 *            it the session takes nothing new until it is resumed. Every message sent to it
 *            meanwhile, from this client or from anywhere else, is accepted as usual (a send gets
 *            its `sent`) and held, in order. Its `id` is the one the message keeps: when the session
 *            is resumed every held message is reported delivered under it, by a `messageDelivered`
 *            with that id. A send with interrupt while it is paused stops the running turn if there
 *            is one, and its message is held like any other; it resumes nothing.
 * resume     resumes the session: what it held starts one turn, its first message holding every
 *            held message in the order they came and each one reported delivered (above) when the
 *            turn starts; a session resumed while its turn is still running gets them in that turn
 *            instead, each reported delivered when the model takes it.
 *            pause and resume have no reply of their own: the session's row is pushed (rowUpdated,
 *            its `pause` field, shared/validation/Session.ts), also when nothing changed because
 *            the session was paused already, or not paused. A session that is not the user's is an
 *            `error`, as for cancel.
 * subscribe  follows the live events of every session in `sessionIds` from now on, e.g. after a
 *            reconnect: 1 to SUBSCRIBE_BATCH_MAX ids, so a client following more splits them over
 *            several subscribes. The ids are checked together; the connection joins each one that
 *            is the user's, and is answered with one `subscribed` naming those, when there are any,
 *            followed by one `error` "No such session" when any id is not the user's or does not
 *            exist (the two are not told apart). A refused id never stops the others from being
 *            joined. Events sent while the client was away are not replayed: the client reloads the
 *            conversation over REST (GET /api/v1/sessions/:id/messages, see Transcript.ts), which
 *            carries the words and the tool calls, not the other live events.
 * controlsWatch   follows the live data of a Stop or Kill dialog (AgentControls.ts): `scope` is
 *            {kind:'all'} or {kind:'agent', sessionId}; the server answers with a `controlsPreview`
 *            at once and again on every change in the set, until controlsUnwatch, a new
 *            controlsWatch with the same `scopeKey` (it replaces the old one) or the connection
 *            closes. `scopeKey` (1 to 100 characters) is optional: a connection holds one watch per
 *            key, so a page can watch several scopes at once, and a message with no key is the
 *            original single watch, which a keyless controlsWatch replaces and a keyless
 *            controlsUnwatch ends. A controlsPreview names its scope. A session that is not the
 *            user's is an `error`
 * controlsUnwatch  ends the connection's watch of `scopeKey` (or its keyless watch); nothing
 *            happens when it has none
 * liveWatch  follows a project's live work data (LiveWork.ts): answered with liveWatching, then
 *            presence, worktreeLive and collisions messages for that project until liveUnwatch or the
 *            connection closes. A project that is not the user's is an `error`
 * liveUnwatch  stops following the project; nothing happens when it was not followed
 * resourceWatch  follows the live resource use of the connection's user (ResourceUsage.ts): answered
 *            with resourceWatching, then a resourceUsage message after each finished sampler cycle
 *            until resourceUnwatch or the connection closes. Watching twice is one watch
 * resourceUnwatch  stops following it; nothing happens when it was not followed
 * ping       answered with pong, for a client that wants to check the connection is alive
 */
export const ClientMessageSchema = v.pipe(
  v.variant('type', [
    SendSchema,
    v.object({ type: v.literal('cancel'), sessionId: SessionIdSchema }),
    v.object({ type: v.literal('pause'), sessionId: SessionIdSchema }),
    v.object({ type: v.literal('resume'), sessionId: SessionIdSchema }),
    v.object({
      type: v.literal('subscribe'),
      sessionIds: v.pipe(
        v.array(SessionIdSchema),
        v.minLength(1),
        v.maxLength(SUBSCRIBE_BATCH_MAX),
      ),
    }),
    v.object({
      type: v.literal('controlsWatch'),
      scope: ControlsScopeSchema,
      scopeKey: v.optional(ScopeKeySchema),
    }),
    v.object({ type: v.literal('controlsUnwatch'), scopeKey: v.optional(ScopeKeySchema) }),
    LiveWatchSchema,
    LiveUnwatchSchema,
    ResourceWatchSchema,
    ResourceUnwatchSchema,
    v.object({ type: v.literal('ping') }),
  ]),
  v.check(
    (message) =>
      message.type !== 'send' ||
      message.interrupt === true ||
      message.artifactId !== undefined ||
      message.walkthroughStuck !== undefined ||
      message.text !== '' ||
      (message.imageIds?.length ?? 0) > 0 ||
      (message.fileIds?.length ?? 0) > 0,
    'A message cannot be empty',
  ),
  v.check(
    (message) =>
      message.type !== 'send' ||
      (message.imageIds?.length ?? 0) + (message.fileIds?.length ?? 0) <= ATTACHMENTS_PER_MESSAGE,
    `A message carries at most ${ATTACHMENTS_PER_MESSAGE} attachments, images and files together`,
  ),
);

export type ClientMessage = v.InferOutput<typeof ClientMessageSchema>;

/*
 * `flow`: one hub message went from one session to another, sent once per message when the hub
 * sends it, never per delivery attempt. `line` is consult when it travels a consult line (to or from
 * a consultant session, mode consult), else delegate. `what`:
 *  - debrief   the closing report a dispatched session sends up when its run ends, the run finished
 *  - backBrief that report when the run was a back brief (mode brief)
 *  - failure   that report when the run did not finish (failed, stopped, stalled or interrupted);
 *              a failed back brief is a failure
 *  - message   every other one: a dispatch's text, an addendum, an approval, a consult question, a
 *              question asked up the line (ask_agent), its answer, and a consultant's reply
 * From the sender to the receiver: a dispatch goes parent to child, a report or a question child
 * to parent, an answer parent to child. A message the user types is no flow.
 */
export const FlowMessageSchema = v.object({
  type: v.literal('flow'),
  fromSessionId: SessionIdSchema,
  toSessionId: SessionIdSchema,
  line: v.picklist(['delegate', 'consult']),
  what: v.picklist(['message', 'backBrief', 'debrief', 'failure']),
});

export type FlowMessage = v.InferOutput<typeof FlowMessageSchema>;

/*
 * `sent`: the answer to a send that carried text or images, once the hub has accepted the message: the
 * session exists (a send without a sessionId has created it, and `sessionId` is its id) and the
 * message has been handed to the agent, either into the session's running turn or as the first
 * message of a turn it starts, or held while the session is paused (pause, above). Sent once per
 * send, to the sending connection only, and no `sent` is sent for a send that was refused (that is
 * an `error`) or for an interrupt with no text, which has no message of its own. The replies (`sent` or `error`) to the sends of one connection arrive in
 * the order the sends were made. A reply carries the `clientId` of its send when the send had one
 * (see send above), and a client pairs it by that; a reply with none belongs to a send that had
 * none (an older client), which pairs by order: the oldest unanswered send.
 *
 * `id` identifies the message in its turn. For a message that went into a running turn it is the
 * `id` of the `messageDelivered` event that follows when the model takes the message, so a client
 * matches its queued bubble by id. A message that started a turn (a new session's first message, a
 * send with no turn running, an interrupt's message) is delivered by starting the turn; its `id` is
 * the id the turn gave its first message, which the `messageDelivered` sent as the turn starts
 * repeats (SessionEvent.ts), and which the client already holds. A message
 * held for a paused session is delivered after the resume, and always reported by a
 * `messageDelivered` of its `id`, whether it went into a running turn or into the turn the resume
 * started.
 *
 * Order: `sent` comes before the `messageDelivered` of its id, before the `rulesInjected` of the
 * message, and before every event of the turn the message starts, so for a new session it comes
 * before every event of that session (the session's rowUpdated can come first). An interrupt's
 * `sent` comes after the events that close the turn it stopped (turnEnd, turnInterrupted). A turn
 * already running streams on meanwhile, so a mid-turn message's `sent` can follow that turn's
 * events.
 */
export const SentMessageSchema = v.object({
  type: v.literal('sent'),
  sessionId: SessionIdSchema,
  id: v.string(),
  clientId: v.optional(ClientIdSchema),
});

export type SentMessage = v.InferOutput<typeof SentMessageSchema>;

/*
 * What the server sends: the session events of every session the connection follows (each carries
 * its sessionId), plus
 *
 * sent        the hub accepted a send with text, images or files (SentMessage below); sent to the connection that
 *             sent it, never to the others following the session
 * subscribed  the connection now follows the sessions in `sessionIds`: those of a subscribe that are
 *             the user's, each once, in the order the subscribe named them
 * pong        the answer to ping
 * error       a client message was refused; `message` is safe to show a user. `clientId` is the
 *             refused send's own, when it had one (send above), and absent on the refusal of any
 *             other message. A turn's own
 *             failure is a session event of type error instead, which carries the sessionId.
 *             `freedImageIds`, on the refusal of a send whose images the hub had taken and then
 *             gave back because the message was never handed over: those images, unsent and free
 *             to go with another message. Absent when the send took no images, or when it failed
 *             after its message was handed over (its images went with it) or before they were
 *             taken; a client puts back only the images named here. `freedFileIds` is the same
 *             for files.
 * rowUpdated  a library row (agent, rule, runbook, role), a project or a session changed on the
 *             server after the response that saved it, carrying the fresh row (RowUpdated.ts; a
 *             session's is its tree entry, state and costs included). Sent to every connection of
 *             the row's owner, whatever session it follows.
 * flow        a hub message went from one session to another (FlowMessage above). Sent like
 *             rowUpdated, to every connection of the owner, with no subscribe.
 * controlsPreview  the live data of the connection's controlsWatch (AgentControls.ts), to that
 *             connection only
 * liveWatching, presence, collisions, and the rowUpdated of kind worktreeLive  a project's live work
 *             data (LiveWork.ts), to the connections that sent liveWatch for it. The worktreeLive
 *             message is not in RowUpdated.ts's union: it goes to a project's watchers, not to the
 *             owner's channel
 * resourceWatching and the rowUpdated of kind resourceUsage  the user's live resource use
 *             (ResourceUsage.ts), to the connections that sent resourceWatch. Like worktreeLive,
 *             the resourceUsage message is not in RowUpdated.ts's union
 */
export type ServerMessage =
  | SessionEvent
  | RowUpdatedMessage
  | FlowMessage
  | SentMessage
  | { type: 'subscribed'; sessionIds: Array<string> }
  | { type: 'pong' }
  | { type: 'controlsPreview'; preview: ControlsPreview }
  | {
      type: 'error';
      message: string;
      clientId?: string;
      freedImageIds?: Array<string>;
      freedFileIds?: Array<string>;
    }
  | LiveWatchingMessage
  | WorktreeLiveMessage
  | PresenceMessage
  | CollisionsMessage
  | ResourceWatchingMessage
  | ResourceUsageMessage;
