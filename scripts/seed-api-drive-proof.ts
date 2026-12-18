import { parseArgs } from 'node:util';
import { sequelize } from '../server/database/models';
import User from '../server/database/models/User';
import { recordProof } from '../server/modules/artifacts/proof/record';
import { artifactLink } from '../server/modules/artifacts/format';
import {
  API_EXCHANGES_VERSION,
  ApiExchangesSchema,
  REDACTED,
} from '../shared/validation/ApiExchanges';
import type {
  ApiExchanges,
  RecordedBody,
  RecordedExchange,
} from '../shared/validation/ApiExchanges';
import * as v from 'valibot';

const { values } = parseArgs({
  options: { user: { type: 'string' }, project: { type: 'string' } },
});

const textBody = (text: string, truncated = false): RecordedBody => ({
  text,
  bytes: text.length,
  truncated,
  binary: false,
});

const outcomeOf = (status: number | null, expectedStatus: number): RecordedExchange['outcome'] => {
  if (status === null) return 'error';
  return status === expectedStatus ? 'pass' : 'fail';
};

const exchange = (
  index: number,
  fields: Pick<RecordedExchange, 'caption' | 'expectedStatus'> & {
    method: string;
    path: string;
    requestBody?: string;
    status: number | null;
    statusText?: string;
    responseBody?: string;
    error?: string;
    requestHeaders?: Array<[string, string]>;
  },
): RecordedExchange => ({
  index,
  caption: fields.caption,
  expectedStatus: fields.expectedStatus,
  outcome: outcomeOf(fields.status, fields.expectedStatus),
  status: fields.status,
  error: fields.error ?? null,
  durationMs: 12 + index * 7,
  request: {
    method: fields.method,
    path: fields.path,
    headers: fields.requestHeaders ?? [['accept', 'application/json']],
    body: fields.requestBody === undefined ? null : textBody(fields.requestBody),
  },
  response:
    fields.status === null
      ? null
      : {
          status: fields.status,
          statusText: fields.statusText ?? '',
          headers: [['content-type', 'application/json']],
          body: textBody(fields.responseBody ?? ''),
        },
});

const exchanges: Array<RecordedExchange> = [
  exchange(0, {
    caption: 'Health check answers',
    expectedStatus: 200,
    method: 'GET',
    path: '/api/v1/health',
    status: 200,
    statusText: 'OK',
    responseBody: '{"ok":true}',
  }),
  exchange(1, {
    caption: 'Create a note as a signed-in user',
    expectedStatus: 201,
    method: 'POST',
    path: '/api/v1/notes',
    requestBody: `{"title":"First","token":"${REDACTED}"}`,
    requestHeaders: [
      ['authorization', REDACTED],
      ['content-type', 'application/json'],
    ],
    status: 201,
    statusText: 'Created',
    responseBody: '{"id":41,"title":"First"}',
  }),
  exchange(2, {
    caption: 'Create a note with no title is refused',
    expectedStatus: 400,
    method: 'POST',
    path: '/api/v1/notes',
    requestBody: '{}',
    status: 400,
    statusText: 'Bad Request',
    responseBody: '{"error":"title is required"}',
  }),
  exchange(3, {
    caption: 'Another user cannot read note 41',
    expectedStatus: 404,
    method: 'GET',
    path: '/api/v1/notes/41',
    status: 200,
    statusText: 'OK',
    responseBody: '{"id":41,"title":"First","owner":"someone else"}',
  }),
  exchange(4, {
    caption: 'Delete note 41',
    expectedStatus: 204,
    method: 'DELETE',
    path: '/api/v1/notes/41',
    status: 204,
    statusText: 'No Content',
  }),
  exchange(5, {
    caption: 'Export endpoint answers within the limit',
    expectedStatus: 200,
    method: 'GET',
    path: '/api/v1/export',
    status: null,
    error: 'The request did not finish within 15 seconds',
  }),
];

const recorded: ApiExchanges = {
  version: API_EXCHANGES_VERSION,
  port: 3000,
  recordedAt: new Date().toISOString(),
  summary: {
    total: exchanges.length,
    passed: exchanges.filter(({ outcome }) => outcome === 'pass').length,
    failed: exchanges.filter(({ outcome }) => outcome !== 'pass').length,
  },
  exchanges,
};

const userIdOf = async (): Promise<number> => {
  if (values.user !== undefined) return Number(values.user);
  const users = await User.findAll({ attributes: ['id', 'email'], order: [['id', 'ASC']] });
  const [only] = users;
  if (only === undefined || users.length > 1) {
    throw new Error(
      `Give --user <id>; users: ${users.map((user) => `${user.id} ${user.email}`).join(', ') || 'none'}`,
    );
  }
  return only.id;
};

console.log(`Database: ${sequelize.getDatabaseName()}`);
const stored = await recordProof({
  userId: await userIdOf(),
  sessionId: null,
  projectId: values.project === undefined ? null : Number(values.project),
  title: 'API drive (seeded fixture)',
  frames: [
    {
      label: `API drive: ${recorded.exchanges.length} requests`,
      kind: 'api-exchanges',
      mime: 'application/json',
      data: new TextEncoder().encode(JSON.stringify(v.parse(ApiExchangesSchema, recorded))),
    },
  ],
});
if (stored.ok) {
  console.log(`Recorded ${stored.value.artifact.id}: ${artifactLink(stored.value.artifact.id)}`);
} else {
  console.error(stored.error.message, stored.error.issues);
  process.exitCode = 1;
}
await sequelize.close();
