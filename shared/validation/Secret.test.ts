// cspell:words GCONV
import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { AccountCreateSchema } from './Account';
import {
  EnvNameSchema,
  ExpiresAtSchema,
  SECRET_VALUE_MAX_BYTES,
  SecretCreateSchema,
  SecretValueSchema,
} from './Secret';

/*
 * The secrets store's validators (Secret.ts): High tier (untrusted input, secrets). Each table
 * names the bug it catches.
 */

const messagesOf = (schema: v.GenericSchema, input: unknown): string =>
  JSON.stringify((v.safeParse(schema, input).issues ?? []).map(({ message }) => message));

describe('SecretValueSchema', () => {
  // Bug caught: an empty or blank value saved (a session would get an empty variable, a clone an
  // empty token), a value one byte over the cap accepted or one at the cap refused (the cap counts
  // UTF-8 bytes, so a multi-byte value reaches it in fewer characters), a NUL accepted (no
  // environment can carry it), line breaks or spaces altered, or a refusal's message quoting the
  // value it refused, which would put the secret in a 400 body.
  const atCap = 'é'.repeat(SECRET_VALUE_MAX_BYTES / 2);
  test.each([
    ['empty', '', false],
    ['only whitespace and line breaks', ' \n\t ', false],
    ['one character', 'x', true],
    ['multi-line with surrounding spaces', '  -----BEGIN KEY-----\nabc\n-----END KEY-----\n', true],
    ['at the cap in two-byte characters', atCap, true],
    ['one byte over the cap', `${atCap}x`, false],
    ['with a NUL', 'abc\0def', false],
    ['a number', 12_345_678, false],
    ['null', null, false],
  ])('%s', (_name, input, accepted) => {
    const result = v.safeParse(SecretValueSchema, input);
    expect(result.success).toBe(accepted);
    if (result.success) expect(result.output).toBe(input as string);
    else if (typeof input === 'string' && input.trim() !== '') {
      expect(messagesOf(SecretValueSchema, input)).not.toContain(input.slice(0, 12));
    }
  });

  // Bug caught: a body around the value whose own refusal quotes it: a whole body that is the token
  // itself, or a bad value inside an account or a project secret.
  test.each([
    ['a body that is the token', SecretCreateSchema, 'sk-live-0123456789abcdef'],
    ['a git body', SecretCreateSchema, { kind: 'git', value: 'sk-live-0123456789abcdef\0' }],
    ['an account body', AccountCreateSchema, { name: 'Work', token: 'sk-live-0123456789abcdef\0' }],
  ])('%s is refused without quoting the value', (_name, schema, input) => {
    expect(v.safeParse(schema, input).success).toBe(false);
    expect(messagesOf(schema, input)).not.toContain('sk-live');
  });
});

describe('EnvNameSchema', () => {
  // Bug caught: a project secret that overrides what the sandbox or the CLI depends on (HOME,
  // PATH, CLAUDE_CONFIG_DIR, LD_PRELOAD, and the C runtime's loader and locale variables that bwrap
  // reads outside the sandbox), sends the CLI's requests and its token elsewhere
  // (ANTHROPIC_BASE_URL, a proxy, a CA bundle, a telemetry, transcript or sign-in endpoint); a name
  // a shell cannot export; or a fine name
  // refused, the hub's own configuration names among them, which the sandbox never sees and a
  // project's services use (High tier: the sandbox's integrity; each name that stays and each that
  // went is a row).
  test.each([
    ['STRIPE_TEST_KEY', true],
    ['_PRIVATE', true],
    ['A1', true],
    ['A'.repeat(128), true],
    ['A'.repeat(129), false],
    ['', false],
    ['lower_case', false],
    ['1STARTS_WITH_DIGIT', false],
    ['HAS-DASH', false],
    ['HAS SPACE', false],
    ['PATH', false],
    ['HOME', false],
    ['TMPDIR', false],
    ['IFS', false],
    ['HTTPS_PROXY', false],
    ['HTTP_PROXY', false],
    ['ALL_PROXY', false],
    ['NO_PROXY', false],
    ['SSL_CERT_FILE', false],
    ['SSL_CERT_DIR', false],
    ['PWD', false],
    ['OLDPWD', false],
    ['SHELL', false],
    ['USER', false],
    ['LOGNAME', false],
    ['LANG', false],
    ['TERM', false],
    ['CLAUDE_CONFIG_DIR', false],
    ['CLAUDE_CODE_OAUTH_TOKEN', false],
    ['ANTHROPIC_BASE_URL', false],
    ['LD_PRELOAD', false],
    ['BUN_CONFIG', false],
    ['NODE_OPTIONS', false],
    ['LC_ALL', false],
    ['GCONV_PATH', false],
    ['GLIBC_TUNABLES', false],
    ['LOCPATH', false],
    ['MALLOC_ARENA_MAX', false],
    ['OTEL_EXPORTER_OTLP_ENDPOINT', false],
    ['CCR_ENDPOINT', false],
    ['SESSION_INGRESS_URL', false],
    ['BETA_TRACING_ENDPOINT', false],
    ['ENABLE_BETA_TRACING_DETAILED', false],
    ['USE_STAGING_OAUTH', false],
    ['PATHS', true],
    ['MY_CLAUDE_KEY', true],
    ['POSTGRES_URL', true],
    // the hub's own configuration: the agent's environment never holds the hub's, so these protect
    // nothing in the sandbox, and a project's own services use the same keys
    ['SECRETS_ENCRYPTION_KEY', true],
    ['POSTGRES_PASSWORD', true],
    ['POSTGRES_HOST', true],
    ['POSTGRES_PORT', true],
    ['POSTGRES_USER', true],
    ['POSTGRES_DB', true],
    ['DB_POOL_MAX', true],
    ['DB_POOL_MIN', true],
    ['DRAGONFLY_PASSWORD', true],
    ['DRAGONFLY_URL', true],
    ['AUTH_STUB_USER_ID', true],
    ['GITHUB_TOKEN', true],
    ['WS_ALLOWED_ORIGINS', true],
    ['RELEVANCE_PICKER', true],
    ['RATE_LIMIT_MAX', true],
    ['PROJECTS_ROOT', true],
    ['HUB_STALL_SECONDS', true],
    ['DATABASE_URL', true],
    ['DB_PASSWORD', true],
    ['REDIS_URL', true],
  ])('%s: accepted %p', (name, accepted) => {
    expect(v.safeParse(EnvNameSchema, name).success).toBe(accepted);
  });
});

describe('ExpiresAtSchema', () => {
  // Bug caught: an expiry that is not a real moment stored (a bare date read in local time, a
  // 31 February rolled into March, no offset), or null not accepted as "clear".
  test.each([
    ['2027-01-31T00:00:00Z', true],
    ['2027-01-31T09:30:00.000+02:00', true],
    ['2027-01-31', false],
    ['2027-01-31T00:00:00', false],
    ['2027-02-31T00:00:00Z', false],
    ['soon', false],
    [null, true],
  ])('%p: accepted %p', (input, accepted) => {
    expect(v.safeParse(ExpiresAtSchema, input).success).toBe(accepted);
  });
});
