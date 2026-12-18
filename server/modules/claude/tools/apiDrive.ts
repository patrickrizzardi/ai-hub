import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  API_DRIVE_METHODS,
  API_DRIVE_CAPTION_MAX,
  API_DRIVE_MAX_HEADERS,
  API_DRIVE_MAX_REQUESTS,
  API_DRIVE_PATH_MAX,
  API_DRIVE_REQUEST_BODY_MAX_BYTES,
  CALL_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
} from '../../apiDrive';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';

export const API_DRIVE_DESCRIPTION = `Send HTTP requests, in the order given, to the app in this session's sandbox at 127.0.0.1 on the given port, and have the hub record them as a proof artifact: a one-screen scoreboard with a line per request (caption, expected status, status the app answered, pass or fail) that opens to the full request and response. Each request carries the status you expect, written before you see an answer; the hub marks it pass when the answered status equals it, and nothing you write can change that mark. Give a path only, never a URL or host: the requests go to the sandbox's own app and nowhere else, and a redirect is recorded, not followed. Header values and JSON fields whose names look secret, and the owner's saved secret values, are replaced by [redacted] in the record and in the answer. At most ${API_DRIVE_MAX_REQUESTS} requests per call, one call at a time per session. A request that gets no answer within ${REQUEST_TIMEOUT_MS / 1000} seconds is recorded as an error and counts as a fail; requests not started within ${CALL_TIMEOUT_MS / 1000} seconds of the call's start are recorded the same way. Answers with the scoreboard as text and the proof artifact's id. Refused: no running sandbox for this session, nothing listening on the port (the first request cannot connect), a second call while one runs, a pull request for a session with no project, and any request outside the limits above. The proof is stored but not marked ready by this tool.`;

const requestInput = z.object({
  caption: z
    .string()
    .min(1)
    .max(API_DRIVE_CAPTION_MAX)
    .describe('What this request proves, in a few words; it is the line on the scoreboard'),
  method: z.enum(API_DRIVE_METHODS),
  path: z
    .string()
    .min(1)
    .max(API_DRIVE_PATH_MAX)
    .describe(
      'The request target: starts with one "/", with the query string if any, such as /api/v1/notes?limit=5',
    ),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      `Header names and values, at most ${API_DRIVE_MAX_HEADERS}; the hub sets Host, Connection and Content-Length itself`,
    ),
  body: z
    .string()
    .optional()
    .describe(
      `The request body as text, at most ${API_DRIVE_REQUEST_BODY_MAX_BYTES} bytes; set a content-type header for JSON`,
    ),
  expectedStatus: z
    .number()
    .int()
    .min(100)
    .max(599)
    .describe('The HTTP status this request must be answered with to pass'),
});

const input = {
  port: z.number().int().min(1).max(65535).describe("The port the sandbox's app listens on"),
  requests: z.array(requestInput).min(1).max(API_DRIVE_MAX_REQUESTS),
  prNumber: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "The pull request this proves, in the session's project; a proof for a new head SHA of the same pull request replaces the proofs of its older heads",
    ),
  headSha: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .optional()
    .describe("The pull request's head commit, as pr_read gives it"),
  title: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("The artifact's title; left out, 'API drive'"),
};

export const apiDriveTool = (ops: HubOps): ReturnType<typeof tool<typeof input>> =>
  tool('api_drive', API_DRIVE_DESCRIPTION, input, async (arguments_) => {
    try {
      const answer = await ops.apiDrive(arguments_);
      const stored =
        answer.artifactId === null
          ? `The proof was not stored: ${answer.problem ?? 'unknown reason'}.`
          : `Proof artifact ${answer.artifactId} (${answer.link ?? ''}).`;
      return toolText(`${answer.scoreboard}\n${stored}`);
    } catch (error) {
      return failure('API drive refused', error);
    }
  });
