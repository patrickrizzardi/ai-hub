import mysql from 'mysql2';
import type net from 'node:net';
import tls from 'node:tls';
import { RowSink } from './answer';
import type { RowAnswer } from './answer';
import type { Dialer } from './dial';
import type { DriverCall, SqlDriver } from './driver';
import { STATEMENT_GRACE_MS, STOP_TIMEOUT_MS } from './limits';
import type { QueryLimits } from './limits';
import { loginOf } from './target';
import type { DatabaseTarget } from './target';

const configOf = (
  target: DatabaseTarget,
  dialer: Dialer,
  limits: QueryLimits,
  onSocket: (socket: net.Socket) => void,
): mysql.ConnectionOptions => ({
  user: loginOf(target),
  ...(target.password === null ? {} : { password: target.password }),
  ...(target.name === null ? {} : { database: target.name }),
  host: target.host,
  port: target.port,
  stream: () => {
    const socket = dialer.open();
    onSocket(socket);
    return socket;
  },
  ...(dialer.tls === null
    ? {}
    : {
        ssl: {
          rejectUnauthorized: true,
          ...(target.caPem === null ? {} : { ca: [...tls.rootCertificates, target.caPem] }),
        },
      }),
  connectTimeout: limits.connectTimeoutMs,
  rowsAsArray: true,
  multipleStatements: false,
  dateStrings: false,
  supportBigNumbers: true,
  bigNumberStrings: true,
});

const exec = async (connection: mysql.Connection, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    connection.query(sql, (error) => (error === null ? resolve() : reject(error)));
  });

const NEEDS_TLS_MESSAGE =
  "MySQL asked this login to finish with the server's RSA key (caching_sha2_password, a first login the server has not cached), which the hub only does over TLS because the key would travel unprotected. Turn TLS on for this entry (with its CA certificate if the server's is self-signed), or log in once as this user over TLS so the server caches it";

const connect = async (connection: mysql.Connection): Promise<void> =>
  new Promise((resolve, reject) => {
    connection.connect((error) => {
      if (error === null) {
        resolve();
        return;
      }
      reject(
        (error as { code?: string }).code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED'
          ? new Error(NEEDS_TLS_MESSAGE)
          : error,
      );
    });
  });

const readRows = async (
  connection: mysql.Connection,
  sql: string,
  limits: QueryLimits,
): Promise<RowAnswer> => {
  await exec(
    connection,
    `SET SESSION max_execution_time = ${limits.deadlineMs + STATEMENT_GRACE_MS}`,
  ).catch(() => undefined);
  await exec(connection, 'SET SESSION TRANSACTION READ ONLY');
  await exec(connection, 'START TRANSACTION READ ONLY');
  return new Promise<RowAnswer>((resolve, reject) => {
    const sink = new RowSink(limits);
    let columns: Array<string> = [];
    const query = connection.query({ sql, rowsAsArray: true });
    query.on('fields', (fields: Array<{ name: string }>) => {
      columns = fields.map(({ name }) => name);
    });
    const stream = query.stream();
    stream.on('data', (row: Array<unknown>) => {
      if (sink.push(row)) return;
      stream.destroy();
      resolve(sink.answer(columns));
    });
    stream.on('end', () => resolve(sink.answer(columns)));
    stream.on('error', reject);
  });
};

const killQuery = async (config: mysql.ConnectionOptions, threadId: number): Promise<void> => {
  const control = mysql.createConnection({ ...config, connectTimeout: STOP_TIMEOUT_MS });
  control.on('error', () => undefined);
  await connect(control)
    .then(async () => exec(control, `KILL QUERY ${threadId}`))
    .catch(() => undefined);
  control.destroy();
};

export const startMysql: SqlDriver = (target, dialer, sql, limits): DriverCall<RowAnswer> => {
  const sockets: Array<net.Socket> = [];
  const config = configOf(target, dialer, limits, (socket) => sockets.push(socket));
  const connection = mysql.createConnection(config);
  connection.on('error', () => undefined);
  const result = (async (): Promise<RowAnswer> => {
    await connect(connection);
    try {
      return await readRows(connection, sql, limits);
    } finally {
      connection.destroy();
    }
  })();
  result.catch(() => undefined);
  const stop = async (): Promise<void> => {
    const { threadId } = connection;
    if (typeof threadId === 'number' && Number.isInteger(threadId) && threadId > 0) {
      await killQuery(
        configOf(target, dialer, limits, () => undefined),
        threadId,
      );
    }
    for (const socket of sockets) socket.destroy();
    connection.destroy();
  };
  return { result, stop };
};
