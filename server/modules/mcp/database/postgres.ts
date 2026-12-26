import pg from 'pg';
import type net from 'node:net';
import { RowSink } from './answer';
import type { RowAnswer } from './answer';
import type { Dialer } from './dial';
import type { DriverCall, SqlDriver } from './driver';
import { STATEMENT_GRACE_MS, STOP_TIMEOUT_MS } from './limits';
import type { QueryLimits } from './limits';
import { loginOf } from './target';
import type { DatabaseTarget } from './target';

const FETCH_BATCH_ROWS = 200;
const INT8_OID = 20;

const typeParsers = {
  getTypeParser: (oid: number, format?: 'text' | 'binary'): ((text: string) => unknown) =>
    oid === INT8_OID
      ? (text: string): string => text
      : (pg.types.getTypeParser(oid, format) as (text: string) => unknown),
};
const DIRECT_KEYWORDS = /^\s*(explain|show)\b/i;

const configOf = (
  target: DatabaseTarget,
  dialer: Dialer,
  limits: QueryLimits,
  onSocket: (socket: net.Socket) => void,
): pg.ClientConfig => ({
  user: loginOf(target),
  ...(target.password === null ? {} : { password: target.password }),
  ...(target.name === null ? {} : { database: target.name }),
  host: target.host,
  port: target.port,
  ssl: dialer.tls ?? false,
  stream: () => {
    const socket = dialer.open();
    onSocket(socket);
    return socket;
  },
  connectionTimeoutMillis: limits.connectTimeoutMs,
  statement_timeout: limits.deadlineMs + STATEMENT_GRACE_MS,
  idle_in_transaction_session_timeout: limits.deadlineMs + STATEMENT_GRACE_MS,
  application_name: 'ai-hub-mcp',
  types: typeParsers,
});

const columnsOf = (fields: Array<pg.FieldDef>): Array<string> => fields.map(({ name }) => name);

const read = async (client: pg.Client, sql: string, limits: QueryLimits): Promise<RowAnswer> => {
  const sink = new RowSink(limits);
  await client.query('BEGIN READ ONLY');
  if (DIRECT_KEYWORDS.test(sql)) {
    const result = await client.query({
      name: 'hub_direct',
      text: sql,
      rowMode: 'array',
    });
    for (const row of result.rows as Array<Array<unknown>>) if (!sink.push(row)) break;
    await client.query('ROLLBACK');
    return sink.answer(columnsOf(result.fields));
  }
  await client.query({
    name: 'hub_declare',
    text: `DECLARE hub_cursor NO SCROLL CURSOR FOR ${sql}`,
  });
  let columns: Array<string> = [];
  for (;;) {
    const page = await client.query({
      text: `FETCH FORWARD ${FETCH_BATCH_ROWS} FROM hub_cursor`,
      rowMode: 'array',
    });
    columns = columnsOf(page.fields);
    for (const row of page.rows as Array<Array<unknown>>) if (!sink.push(row)) break;
    if (sink.full || page.rows.length < FETCH_BATCH_ROWS) break;
  }
  await client.query('CLOSE hub_cursor');
  await client.query('ROLLBACK');
  return sink.answer(columns);
};

const terminateBackend = async (config: pg.ClientConfig, backendPid: number): Promise<boolean> => {
  const control = new pg.Client({ ...config, connectionTimeoutMillis: STOP_TIMEOUT_MS });
  control.on('error', () => undefined);
  try {
    await control.connect();
    await control.query('SELECT pg_terminate_backend($1)', [backendPid]);
    return true;
  } catch {
    return false;
  } finally {
    await control.end().catch(() => undefined);
  }
};

export const startPostgres: SqlDriver = (target, dialer, sql, limits): DriverCall<RowAnswer> => {
  const sockets: Array<net.Socket> = [];
  const config = configOf(target, dialer, limits, (socket) => sockets.push(socket));
  const client = new pg.Client(config);
  client.on('error', () => undefined);
  const result = (async (): Promise<RowAnswer> => {
    await client.connect();
    try {
      return await read(client, sql, limits);
    } finally {
      await client.end().catch(() => undefined);
    }
  })();
  result.catch(() => undefined);
  const stop = async (): Promise<void> => {
    const backendPid = (client as unknown as { processID: number | null }).processID;
    if (typeof backendPid === 'number' && backendPid > 0) {
      await terminateBackend(
        configOf(target, dialer, limits, () => undefined),
        backendPid,
      );
    }
    for (const socket of sockets) socket.destroy();
  };
  return { result, stop };
};
