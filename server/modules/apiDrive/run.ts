import * as v from 'valibot';
import { API_EXCHANGES_VERSION, ApiExchangesSchema } from '../../../shared/validation/ApiExchanges';
import type { ApiExchanges, RecordedExchange } from '../../../shared/validation/ApiExchanges';
import { PROOF_API_EXCHANGES_MAX_BYTES } from '../../../shared/validation/Artifact';
import { recordProof } from '../artifacts';
import { driveOk, driveRefused, messageOf } from '../browserDriver';
import type { DialApp, DriveResult } from '../browserDriver';
import { discardUnclaimedSetup } from '../proofSetup';
import type { Redactor } from '../secrets';
import type { ApiDriveInput, ApiDriveRequest } from './input';
import {
  CALL_TIMEOUT_MS,
  RECORDED_REQUEST_BODY_CHARS,
  RECORDED_RESPONSE_BODY_CHARS,
  REQUEST_TIMEOUT_MS,
} from './limits';
import { exchangeOverSocket } from './rawHttp';
import type { RawResponse } from './rawHttp';
import { recordedBody } from './recordBody';
import { createScrubber } from './redact';
import type { Scrubber } from './redact';

export interface ApiDriveOwner {
  userId: number;
  sessionId: string;
  projectId: number | null;
}

export interface ApiDriveOutcome {
  artifactId: string | null;
  problem: string | null;
  data: ApiExchanges;
}

type Answer = { kind: 'answer'; raw: RawResponse } | { kind: 'error'; message: string };

interface Sent {
  request: ApiDriveRequest;
  durationMs: number;
  answer: Answer;
}

const BODY_SCALES = [1, 0.25, 0.0625, 0] as const;

const sessionsRunning = new Set<string>();

const asBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const headerOf = (headers: ReadonlyArray<readonly [string, string]>, name: string): string | null =>
  headers.find(([candidate]) => candidate.toLowerCase() === name)?.[1] ?? null;

const sendAll = async (input: ApiDriveInput, dial: DialApp): Promise<DriveResult<Array<Sent>>> => {
  const deadline = Date.now() + CALL_TIMEOUT_MS;
  const sent: Array<Sent> = [];
  for (const [index, request] of input.requests.entries()) {
    const startedAt = Date.now();
    const budget = Math.min(REQUEST_TIMEOUT_MS, deadline - startedAt);
    const finished = (answer: Answer): void => {
      sent.push({ request, durationMs: Date.now() - startedAt, answer });
    };
    if (budget <= 0) {
      finished({
        kind: 'error',
        message: `Not run: the call's ${CALL_TIMEOUT_MS / 1000} second limit was reached`,
      });
      continue;
    }
    const dialed = await dial(input.port).then(
      (socket) => ({ socket }),
      (error: unknown) => ({ failure: messageOf(error) }),
    );
    if ('failure' in dialed) {
      if (index === 0) return driveRefused(dialed.failure);
      finished({ kind: 'error', message: dialed.failure });
      continue;
    }
    try {
      finished({
        kind: 'answer',
        raw: await exchangeOverSocket(
          dialed.socket,
          {
            method: request.method,
            path: request.path,
            host: `127.0.0.1:${input.port}`,
            headers: Object.entries(request.headers),
            body: request.body === undefined ? null : asBytes(request.body),
          },
          budget,
        ),
      });
    } catch (error) {
      finished({ kind: 'error', message: messageOf(error) });
    }
  }
  return driveOk(sent);
};

const recordedExchange = (
  index: number,
  { request, durationMs, answer }: Sent,
  scrubber: Scrubber,
  scale: number,
): RecordedExchange => {
  const headerPairs = Object.entries(request.headers);
  const recordedRequest: RecordedExchange['request'] = {
    method: request.method,
    path: scrubber.path(request.path),
    headers: scrubber.headers(headerPairs),
    body:
      request.body === undefined
        ? null
        : recordedBody({
            bytes: asBytes(request.body),
            totalBytes: asBytes(request.body).length,
            alreadyCut: false,
            contentType: headerOf(headerPairs, 'content-type'),
            scrubber,
            maxChars: Math.floor(RECORDED_REQUEST_BODY_CHARS * scale),
          }),
  };
  const base = {
    index,
    caption: request.caption,
    expectedStatus: request.expectedStatus,
    durationMs,
    request: recordedRequest,
  };
  if (answer.kind === 'error') {
    return {
      ...base,
      outcome: 'error',
      status: null,
      error: scrubber.text(answer.message),
      response: null,
    };
  }
  const { raw } = answer;
  return {
    ...base,
    outcome: raw.status === request.expectedStatus ? 'pass' : 'fail',
    status: raw.status,
    error: null,
    response: {
      status: raw.status,
      statusText: scrubber.text(raw.statusText),
      headers: scrubber.headers(raw.headers),
      body: recordedBody({
        bytes: raw.body,
        totalBytes: raw.bodyBytes,
        alreadyCut: raw.bodyCut,
        contentType: headerOf(raw.headers, 'content-type'),
        scrubber,
        maxChars: Math.floor(RECORDED_RESPONSE_BODY_CHARS * scale),
      }),
    },
  };
};

const recordedAll = (
  port: number,
  sent: ReadonlyArray<Sent>,
  redactor: Redactor,
  scale: number,
): ApiExchanges => {
  const scrubber = createScrubber(redactor);
  for (const [index, one] of sent.entries()) recordedExchange(index, one, scrubber, scale);
  const exchanges = sent.map((one, index) => recordedExchange(index, one, scrubber, scale));
  const passed = exchanges.filter(({ outcome }) => outcome === 'pass').length;
  return {
    version: API_EXCHANGES_VERSION,
    port,
    recordedAt: new Date().toISOString(),
    summary: { total: exchanges.length, passed, failed: exchanges.length - passed },
    exchanges,
  };
};

const fittingRecord = (
  port: number,
  sent: ReadonlyArray<Sent>,
  redactor: Redactor,
): { data: ApiExchanges; encoded: Uint8Array } => {
  let last: { data: ApiExchanges; encoded: Uint8Array } | null = null;
  for (const scale of BODY_SCALES) {
    const data = v.parse(ApiExchangesSchema, recordedAll(port, sent, redactor, scale));
    last = { data, encoded: asBytes(JSON.stringify(data)) };
    if (last.encoded.length <= PROOF_API_EXCHANGES_MAX_BYTES) break;
  }
  if (last === null) throw new Error('No body scale to record with');
  return last;
};

const store = async (
  owner: ApiDriveOwner,
  input: ApiDriveInput,
  recorded: { data: ApiExchanges; encoded: Uint8Array },
): Promise<ApiDriveOutcome> => {
  const { data, encoded } = recorded;
  try {
    const stored = await recordProof({
      userId: owner.userId,
      sessionId: owner.sessionId,
      projectId: owner.projectId,
      ...(input.prNumber === undefined ? {} : { prNumber: input.prNumber }),
      ...(input.headSha === undefined ? {} : { prHeadSha: input.headSha }),
      title: input.title ?? (input.prNumber === undefined ? 'API drive' : undefined),
      frames: [
        {
          label: `API drive: ${data.summary.total} ${data.summary.total === 1 ? 'request' : 'requests'}`,
          kind: 'api-exchanges',
          mime: 'application/json',
          data: encoded,
        },
      ],
    });
    if (stored.ok) return { artifactId: stored.value.artifact.id, problem: null, data };
    return {
      artifactId: null,
      problem: `Storing the proof failed: ${stored.error.message}`,
      data,
    };
  } catch (error) {
    return { artifactId: null, problem: `Storing the proof failed: ${messageOf(error)}`, data };
  }
};

export const runApiDrive = async ({
  owner,
  dial,
  input,
  redactor,
}: {
  owner: ApiDriveOwner;
  dial: DialApp;
  input: ApiDriveInput;
  redactor: Redactor;
}): Promise<DriveResult<ApiDriveOutcome>> => {
  if (sessionsRunning.has(owner.sessionId)) {
    return driveRefused('An API drive of this session is still running; wait for its answer');
  }
  sessionsRunning.add(owner.sessionId);
  try {
    const sent = await sendAll(input, dial);
    if (!sent.ok) return sent;
    await discardUnclaimedSetup(owner.sessionId).catch((error: unknown) => {
      console.error(`Session ${owner.sessionId}: discarding its proof setup phases failed`, error);
    });
    return driveOk(await store(owner, input, fittingRecord(input.port, sent.value, redactor)));
  } finally {
    sessionsRunning.delete(owner.sessionId);
  }
};
