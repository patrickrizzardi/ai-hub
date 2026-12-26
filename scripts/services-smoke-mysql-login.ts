import { SQL } from 'bun';
import type { AdminTarget, ProjectGrant } from '../server/modules/services/definition';
import type { Instances } from '../server/modules/services/instances';
import { registry } from '../server/modules/services/registry';
import type { ServiceInstanceView } from '../shared/validation/Services';

const ER_SPECIFIC_ACCESS_DENIED_ERROR = 1227;

interface Deps {
  instances: Instances;
  log: (line: string) => void;
}

interface MysqlLogin {
  instance: ServiceInstanceView;
  grant: ProjectGrant;
}

const connect = (admin: AdminTarget, username: string, password: string, database?: string): SQL =>
  new SQL({
    adapter: 'mysql',
    hostname: admin.host,
    port: admin.port,
    username,
    password,
    ...(database === undefined ? {} : { database }),
    max: 1,
    tls: { rejectUnauthorized: false },
  });

const expectEqual = (what: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(`${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
};

const processGrantChecks = async (
  log: Deps['log'],
  admin: AdminTarget,
  grant: ProjectGrant,
): Promise<void> => {
  const root = connect(admin, admin.user, admin.password);
  const ownTablesSeenByLogin = async (): Promise<number> => {
    const login = connect(admin, grant.user, grant.password, grant.databases[0]);
    try {
      const [row] = await login<Array<{ n: number }>>`
        SELECT count(*) AS n FROM information_schema.INNODB_TABLES WHERE name LIKE 'smoke\\_app/%'`;
      return Number(row?.n ?? -1);
    } finally {
      await login.close();
    }
  };
  try {
    const [user] = await root<Array<Record<string, string>>>`
      SELECT * FROM mysql.user WHERE User = ${grant.user} AND Host = '%'`;
    const globalPrivileges = Object.entries(user ?? {})
      .filter(([column, value]) => column.endsWith('_priv') && value === 'Y')
      .map(([column]) => column);
    expectEqual('global privileges of the project login', globalPrivileges, ['Process_priv']);
    const [dynamic] = await root<Array<{ n: number }>>`
      SELECT count(*) AS n FROM mysql.global_grants WHERE USER = ${grant.user} AND HOST = '%'`;
    expectEqual('dynamic privileges of the project login', Number(dynamic?.n), 0);
    const shown = await root.unsafe<Array<Record<string, string>>>(
      `SHOW GRANTS FOR '${grant.user}'@'%'`,
    );
    const lines = shown.map((row) => Object.values(row)[0] ?? '');
    expectEqual(
      'SHOW GRANTS lines without the grantee, sorted',
      lines.map((line) => line.replace(/ TO .*$/, '')).toSorted(),
      [
        'GRANT ALL PRIVILEGES ON `smoke\\_app\\_%`.*',
        'GRANT ALL PRIVILEGES ON `smoke\\_app`.*',
        'GRANT PROCESS ON *.*',
      ],
    );
    log(`process grant: SHOW GRANTS lists ${lines.join(' | ')}`);
    const seen = await ownTablesSeenByLogin();
    if (seen < 1) throw new Error(`the project login reads no table of its own in INNODB_TABLES`);
    log(`process grant: the project login reads ${seen} of its own tables in INNODB_TABLES`);

    await root.unsafe(`REVOKE PROCESS ON *.* FROM '${grant.user}'@'%'`);
    const withoutProcess = await ownTablesSeenByLogin().then(
      (seenTables) => `read ${seenTables} tables`,
      (error: unknown) => (error as { errno?: number }).errno,
    );
    expectEqual(
      'INNODB_TABLES read without PROCESS',
      withoutProcess,
      ER_SPECIFIC_ACCESS_DENIED_ERROR,
    );
    await registry.get('mysql').provision(admin, grant);
    const after = await ownTablesSeenByLogin();
    if (after < 1) throw new Error('the next provision did not give PROCESS back');
    log(
      `process grant: revoked, the login was refused INNODB_TABLES; after the next provision it reads ${after}`,
    );
  } finally {
    await root.close();
  }
};

const mysqlByUrl = async (
  log: Deps['log'],
  admin: AdminTarget,
  { instance, grant }: MysqlLogin,
): Promise<void> => {
  const { url } = registry
    .get('mysql')
    .exposedValues(
      { host: admin.host, port: admin.port, version: instance.version },
      { user: grant.user, password: grant.password, database: grant.databases[0] ?? '' },
    );
  const sql = new SQL(url);
  try {
    const [row] = await sql<Array<{ cipher: string | null }>>`
      SELECT (SELECT variable_value FROM performance_schema.session_status
               WHERE variable_name = 'Ssl_cipher') AS cipher`;
    log(
      `mysql ${instance.version} by its exposed URL (${url.replace(grant.password, '***')}): connected, TLS cipher ${row?.cipher === '' || row?.cipher === null ? 'none' : String(row?.cipher)}`,
    );
  } finally {
    await sql.close();
  }
};

export const mysqlLoginChecks = async (
  { instances, log }: Deps,
  login: MysqlLogin,
): Promise<void> => {
  const admin = await instances.adminTarget(login.instance.id);
  await mysqlByUrl(log, admin, login);
  await processGrantChecks(log, admin, login.grant);
};
