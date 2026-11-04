// Run with bun inside the hub stand-in: how Bun's SQL client authenticates a fresh
// caching_sha2_password user on MySQL 8.4 (plain, TLS, public key retrieval) and on 5.7.
import { SQL } from 'bun'
import { readFileSync } from 'node:fs'

const env = Object.fromEntries(
  readFileSync('/services-sock/spike-passwords.env', 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split('=', 2) as [string, string]),
)
const pw = `${env.PG.slice(0, 12)}bProj`
const base = { hostname: 'services-host', username: 'proj_b', password: pw, database: 'proj_b', adapter: 'mysql' as const }

async function attempt(label: string, opts: Record<string, unknown>) {
  const s = new SQL({ ...base, ...opts } as any)
  try {
    const [r] = await s`select current_user() as u, @@version as v, (select variable_value from performance_schema.session_status where variable_name = 'Ssl_cipher') as cipher`
    console.log(`${label}: OK ${JSON.stringify(r)}`)
  } catch (e: any) {
    console.log(`${label}: FAIL ${e.code ?? e.errno} ${e.message}`)
  } finally {
    await s.close()
  }
}

await attempt('8.4 plain', { port: 13306 })
await attempt('8.4 tls (server self-signed, unverified)', { port: 13306, tls: { rejectUnauthorized: false } })
await attempt('8.4 plain again (server has now cached the hash)', { port: 13306 })
await attempt('5.7 plain', { port: 13307 })
await attempt('5.7 tls', { port: 13307, tls: { rejectUnauthorized: false } })
