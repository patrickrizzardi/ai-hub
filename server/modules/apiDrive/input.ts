import * as v from 'valibot';
import {
  API_DRIVE_CAPTION_MAX,
  API_DRIVE_HEADER_VALUE_MAX,
  API_DRIVE_MAX_HEADERS,
  API_DRIVE_MAX_REQUESTS,
  API_DRIVE_PATH_MAX,
  API_DRIVE_REQUEST_BODY_MAX_BYTES,
} from './limits';

export const API_DRIVE_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const;

const FORBIDDEN_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'proxy-connection',
  'keep-alive',
  'te',
  'expect',
]);

const HeaderNameSchema = v.pipe(
  v.string(),
  v.regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/, 'A header name is letters, digits and - _ . only'),
  v.check(
    (name) => !FORBIDDEN_HEADERS.has(name.toLowerCase()),
    'This header is set by the hub and cannot be given',
  ),
);

const HeaderValueSchema = v.pipe(
  v.string(),
  v.maxLength(API_DRIVE_HEADER_VALUE_MAX),
  v.regex(/^[\t\x20-\x7e]*$/, 'A header value is printable ASCII on one line'),
);

const HeadersSchema = v.pipe(
  v.record(HeaderNameSchema, HeaderValueSchema),
  v.check(
    (headers) => Object.keys(headers).length <= API_DRIVE_MAX_HEADERS,
    `At most ${API_DRIVE_MAX_HEADERS} headers`,
  ),
  v.check(
    (headers) =>
      new Set(Object.keys(headers).map((name) => name.toLowerCase())).size ===
      Object.keys(headers).length,
    'A header is given once',
  ),
);

const PathSchema = v.pipe(
  v.string(),
  v.maxLength(API_DRIVE_PATH_MAX),
  v.regex(
    /^\/(?!\/)[\x21-\x7e]*$/,
    'The path must start with a single "/" and hold no space or non-ASCII character (percent-encode them). Give a path only, never a URL or a host',
  ),
);

const RequestSchema = v.object({
  caption: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(API_DRIVE_CAPTION_MAX)),
  method: v.picklist(API_DRIVE_METHODS),
  path: PathSchema,
  headers: v.optional(HeadersSchema, {}),
  body: v.optional(
    v.pipe(
      v.string(),
      v.check(
        (body) => Buffer.byteLength(body) <= API_DRIVE_REQUEST_BODY_MAX_BYTES,
        `A request body is at most ${API_DRIVE_REQUEST_BODY_MAX_BYTES} bytes`,
      ),
    ),
  ),
  expectedStatus: v.pipe(v.number(), v.integer(), v.minValue(100), v.maxValue(599)),
});

export const ApiDriveInputSchema = v.object({
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  requests: v.pipe(v.array(RequestSchema), v.minLength(1), v.maxLength(API_DRIVE_MAX_REQUESTS)),
  prNumber: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  headSha: v.optional(
    v.pipe(v.string(), v.regex(/^[0-9a-f]{7,64}$/, 'Must be a lowercase hex SHA')),
  ),
  title: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200))),
});

export type ApiDriveInput = v.InferOutput<typeof ApiDriveInputSchema>;
export type ApiDriveRequest = ApiDriveInput['requests'][number];
