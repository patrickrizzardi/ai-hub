import type { MissExpected } from '../../../shared/validation/SessionRequest';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';

/*
 * The prompt-cache miss detector: decides, for one API request of a session, how many tokens it
 * failed to read from the cache and whether anything explains that (shared/validation/
 * SessionRequest.ts lists the reasons). requestLog.ts feeds it every request and stores the
 * verdict; startTurn sends the run's one notice.
 *
 * The comparison: the previous request on the same model had `cacheRead + cacheCreation` tokens of
 * prompt in the cache when it finished, and the next request's prompt starts with that same
 * prompt, so it should read all of it back. What it does not read was missed. The cache is kept
 * per model, so the miss is counted against the session's previous request on this request's
 * model. A request whose model differs from the session's previous request is still an expected
 * miss, both ways: the first request on a model has nothing cached, and one switching back may
 * not find its old entries, because the API looks for a cached prefix only a limited number of
 * content blocks behind the request's cache breakpoint (a spike's short switch to haiku and back
 * missed 58 and 72 tokens; a long one would miss more, and it is the model change that explains
 * it).
 *
 * Measured against a recording proxy on 117 requests (scenarios with tool calls, resumes, effort,
 * model and rule changes, interrupts): at the default threshold of 128 tokens it raised 4 alarms,
 * all of them the reordered-transcript misses migration 32 fixes, 1 expected miss (a model
 * switch), and no false alarm.
 *
 * Not verified live: a gap past the time to live, a CLI version change and a compaction are taken
 * as expected because each one changes or drops the cached prompt; .claude/plans/parked.md lists
 * what the spike did not exercise.
 */

const HOUR_MS = 3_600_000;
const FIVE_MINUTES_MS = 300_000;

// What the detector needs of an earlier request.
export interface PriorRequest {
  at: Date;
  cliVersion: string | null;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreation5mTokens: number | null;
  cacheCreation1hTokens: number | null;
}

// What it needs of the request being judged.
export interface CurrentRequest {
  at: Date;
  model: string;
  cliVersion: string | null;
  cacheReadTokens: number;
  // the CLI compacted the conversation since the session's previous request
  compacted: boolean;
}

export interface MissVerdict {
  missTokens: number | null;
  missExpected: MissExpected | null;
  missAlarm: boolean;
}

/*
 * How long the previous request's entries live: 5 minutes when it wrote only 5-minute entries,
 * otherwise 1 hour, which is what the CLI writes on a subscription (and what the hub pins,
 * settings.ts). A request that wrote nothing refreshed entries written earlier, assumed 1 hour.
 */
export const cacheLifetimeMs = (prior: PriorRequest): number =>
  (prior.cacheCreation5mTokens ?? 0) > 0 && (prior.cacheCreation1hTokens ?? 0) === 0
    ? FIVE_MINUTES_MS
    : HOUR_MS;

// The session's requests before the one being judged, as far as the detector needs them.
export interface Earlier {
  // the session's previous request, on any model; null for its first
  latestModel: string | null;
  // the session's previous request on the judged request's model; null when there is none
  sameModel: PriorRequest | null;
}

/*
 * The verdict on one request. thresholdTokens is the cacheMissTokens setting: a miss above it with
 * no reason is an alarm, and 0 means no alarm at all.
 */
export const judgeRequest = (
  current: CurrentRequest,
  { latestModel, sameModel }: Earlier,
  thresholdTokens: number,
): MissVerdict => {
  if (latestModel === null) {
    return { missTokens: null, missExpected: 'firstRequest', missAlarm: false };
  }
  if (sameModel === null) {
    return { missTokens: null, missExpected: 'modelChanged', missAlarm: false };
  }
  const cached = sameModel.cacheReadTokens + sameModel.cacheCreationTokens;
  const missTokens = Math.max(0, cached - current.cacheReadTokens);
  let missExpected: MissExpected | null = null;
  if (latestModel !== current.model) {
    missExpected = 'modelChanged';
  } else if (current.at.getTime() - sameModel.at.getTime() > cacheLifetimeMs(sameModel)) {
    missExpected = 'cacheExpired';
  } else if (
    current.cliVersion !== null &&
    sameModel.cliVersion !== null &&
    current.cliVersion !== sameModel.cliVersion
  ) {
    missExpected = 'cliChanged';
  } else if (current.compacted) {
    missExpected = 'compacted';
  }
  const missAlarm = missExpected === null && thresholdTokens > 0 && missTokens > thresholdTokens;
  return { missTokens, missExpected, missAlarm };
};

type TurnNotice = Extract<SessionEventBody, { type: 'turnNotice' }>;

// One alarmed request of a run, for the notice.
export interface MissAlarm {
  requestIndex: number;
  model: string;
  cached: number;
  read: number;
  missTokens: number;
}

const tokens = (n: number): string => n.toLocaleString('en-US');

/*
 * The run's one cacheMiss notice, from its alarmed requests in order; null when there are none.
 * The text carries numbers and the session id only, never anything the user or the model wrote.
 */
export const cacheMissNotice = (sessionId: string, alarms: Array<MissAlarm>): TurnNotice | null => {
  const [first, ...rest] = alarms;
  if (first === undefined) return null;
  const more =
    rest.length === 0
      ? ''
      : ` ${rest.length} more ${rest.length === 1 ? 'request' : 'requests'} of this run missed ${tokens(rest.reduce((sum, alarm) => sum + alarm.missTokens, 0))} tokens more.`;
  return {
    type: 'turnNotice',
    kind: 'cacheMiss',
    requestedModel: null,
    actualModel: first.model,
    message:
      `The prompt cache missed ${tokens(first.missTokens)} tokens in session ${sessionId}: ` +
      `request ${first.requestIndex + 1} of this run read ${tokens(first.read)} of the ` +
      `${tokens(first.cached)} tokens cached before it, and nothing explains the miss, so the ` +
      `rest was sent again at the full input price.${more}`,
  };
};
