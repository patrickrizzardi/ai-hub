// Run with bun inside the hub stand-in (`bun run provision.ts <step>`), using Bun's built-in SQL
// client for Postgres and MySQL alike. Admin passwords come from the file start-services.sh wrote.
//   provision  idempotently create role/user + database for projects a and b on pg17, my84, my57
//   seed       as proj_a: create a table with a row, and a Postgres scratch database
//   check      what each project role can and cannot reach
import { SQL } from 'bun'
import { readFileSync } from 'node:fs'

const env = Object.fromEntries(
  readFileSync('/services-sock/spike-passwords.env', 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split('=', 2) as [string, string]),
)
const projects = ['a', 'b']
// a project's password is derived here only so the spike can re-run; the hub would store a
// generated one in its secrets store
const projectPassword = (p: string) => `${env.PG.slice(0, 12)}${p}Proj`
const pgUrl = (user: string, pw: string, db: string) =>
  `postgres://${user}:${encodeURIComponent(pw)}@services-host:15432/${db}`
// TLS, because MySQL 8.4's caching_sha2_password refuses a plain first login (mysql-auth.ts);
// the server's certificate is the self-signed one it generated, so it is not verified
const myUrl = (port: number, user: string, pw: string, db = '') =>
  ({
    adapter: 'mysql',
    hostname: 'services-host',
    port,
    username: user,
    password: pw,
    database: db || undefined,
    tls: { rejectUnauthorized: false },
  }) as any
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`
const mysqls: [string, number, string][] = [
  ['my84', 13306, env.M84],
  ['my57', 13307, env.M57],
]

async function provisionPg() {
  const admin = new SQL(pgUrl('postgres', env.PG, 'postgres'))
  for (const p of projects) {
    const role = `proj_${p}`
    const [{ exists }] = await admin`select exists(select 1 from pg_roles where rolname = ${role})`
    // CREATE ROLE takes no bind parameters; the role name is ours and the password is quoted
    await admin.unsafe(
      `${exists ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN CREATEDB PASSWORD ${lit(projectPassword(p))}`,
    )
    const [{ dbExists }] =
      await admin`select exists(select 1 from pg_database where datname = ${role}) as "dbExists"`
    if (!dbExists) {
      try {
        await admin.unsafe(`CREATE DATABASE ${role} OWNER ${role}`)
      } catch (e: any) {
        if (e.errno !== '42P04') throw e // duplicate_database: a concurrent run won, which is fine
      }
    }
    await admin.unsafe(`REVOKE CONNECT, TEMPORARY ON DATABASE ${role} FROM PUBLIC`)
    console.log(`pg17 ${role}: role ${exists ? 'existed' : 'created'}, database ${dbExists ? 'existed' : 'created'}`)
  }
  await admin.close()
}

async function provisionMysql() {
  for (const [name, port, pw] of mysqls) {
    const admin = new SQL(myUrl(port, 'root', pw))
    for (const p of projects) {
      const user = `proj_${p}`
      await admin.unsafe(`CREATE USER IF NOT EXISTS '${user}'@'%' IDENTIFIED BY ${lit(projectPassword(p))}`)
      await admin.unsafe(`ALTER USER '${user}'@'%' IDENTIFIED BY ${lit(projectPassword(p))}`)
      await admin.unsafe(`CREATE DATABASE IF NOT EXISTS \`${user}\``)
      // the project's own database plus scratch databases named proj_<p>_<anything>
      await admin.unsafe(`GRANT ALL ON \`${user}\`.* TO '${user}'@'%'`)
      await admin.unsafe(`GRANT ALL ON \`${user}\\_%\`.* TO '${user}'@'%'`)
      const [plugin] = await admin`select plugin from mysql.user where user = ${user}`
      console.log(`${name} ${user}: ensured (auth plugin ${plugin.plugin})`)
    }
    const [v] = await admin`select version() as v`
    console.log(`${name} server version ${v.v}`)
    await admin.close()
  }
}

async function attempt(label: string, f: () => Promise<unknown>) {
  try {
    const r = await f()
    console.log(`${label}: OK ${r === undefined ? '' : JSON.stringify(r)}`)
  } catch (e: any) {
    console.log(`${label}: REFUSED ${e.errno ?? e.code ?? ''} ${e.message}`)
  }
}

async function seed() {
  const a = new SQL(pgUrl('proj_a', projectPassword('a'), 'proj_a'))
  await a`create table if not exists t (id int primary key)`
  await a`insert into t values (1) on conflict do nothing`
  await attempt('pg proj_a creates scratch db proj_a_scratch1', () => a.unsafe('CREATE DATABASE proj_a_scratch1'))
  await a.close()
  for (const [name, port] of mysqls) {
    const m = new SQL(myUrl(port, 'proj_a', projectPassword('a'), 'proj_a'))
    await m`create table if not exists t (id int primary key)`
    await m`insert ignore into t values (1)`
    await attempt(`${name} proj_a creates scratch db proj_a_s1`, () => m.unsafe('CREATE DATABASE IF NOT EXISTS proj_a_s1'))
    await attempt(`${name} proj_a creates db outside its pattern (other_db)`, () => m.unsafe('CREATE DATABASE other_db'))
    await m.close()
  }
}

async function check() {
  const count = async (url: any, q: string) => {
    const s = new SQL(url)
    try {
      return (await s.unsafe(q))[0]
    } finally {
      await s.close()
    }
  }
  const pgCount = "select count(*)::int as tables from information_schema.tables where table_schema = 'public'"
  await attempt('pg proj_a -> proj_a (tables)', () => count(pgUrl('proj_a', projectPassword('a'), 'proj_a'), pgCount))
  await attempt('pg proj_b -> proj_a', () => count(pgUrl('proj_b', projectPassword('b'), 'proj_a'), 'select 1'))
  await attempt('pg proj_b -> proj_a_scratch1 (made by proj_a)', () =>
    count(pgUrl('proj_b', projectPassword('b'), 'proj_a_scratch1'), 'select 1'),
  )
  await attempt('pg proj_b -> postgres (admin db)', () => count(pgUrl('proj_b', projectPassword('b'), 'postgres'), 'select 1'))
  await attempt('pg proj_a superuser?', () =>
    count(pgUrl('proj_a', projectPassword('a'), 'proj_a'), 'select rolsuper, rolcreatedb from pg_roles where rolname = current_user'),
  )
  for (const [name, port] of mysqls) {
    const myCount = "select count(*) as tables from information_schema.tables where table_schema = 'proj_a'"
    await attempt(`${name} proj_a -> proj_a (tables)`, () => count(myUrl(port, 'proj_a', projectPassword('a'), 'proj_a'), myCount))
    await attempt(`${name} proj_b -> proj_a`, () => count(myUrl(port, 'proj_b', projectPassword('b'), 'proj_a'), 'select 1'))
    await attempt(`${name} proj_b -> proj_a_s1`, () => count(myUrl(port, 'proj_b', projectPassword('b'), 'proj_a_s1'), 'select 1'))
  }
}

const step = process.argv[2]
if (step === 'provision') {
  await provisionPg()
  await provisionMysql()
} else if (step === 'seed') await seed()
else if (step === 'check') await check()
else throw new Error(`unknown step ${step}`)
