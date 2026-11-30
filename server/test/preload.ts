import { applyConnectionEnv } from './connection-env';
import { ensureTemplate, prepareScratch, sweepScratch } from './template-database';

/*
 * Runs before a test file's hooks start, so work done here costs no hook any of its 1 second. Only
 * the files under server/test that import the harness get it; the unit tests beside the server and
 * client code need neither the database nor these packages.
 *
 * - The connection settings come from what the hub provides (connection-env.ts) before anything
 *   connects, for every file under server/test.
 * - The migrated template database the harness copies (template-database.ts) is built here, once
 *   across the processes of a run, and the scratch databases of earlier runs are dropped.
 * - The file's own scratch database is copied from it and the models are loaded, connected to it
 *   (they connect once, at import). The harness finds them there.
 * - The packages the app loads are imported too, which is most of what loading the app costs (about
 *   a second under load); the harness's own imports then find them cached. The rest of the app is
 *   loaded by the harness, after the seams it replaces are in place.
 */
const inServerTests = Bun.main.includes('/server/test/');

const usesHarness = async (): Promise<boolean> =>
  inServerTests && (await Bun.file(Bun.main).text()).includes("from './harness'");

// every file under server/test, harness or not: services-provision.test.ts reaches the Postgres
// through database/admin.ts without the harness
if (inServerTests) applyConnectionEnv();

if (await usesHarness()) {
  const template = await ensureTemplate();
  await sweepScratch();
  await Promise.all(
    ['redis', 'yinzerflow', '@anthropic-ai/claude-agent-sdk', 'zod', 'valibot'].map(
      async (name): Promise<unknown> => import(name),
    ),
  );
  await prepareScratch(template);
  await import('../database/models');
}
