import { parseArgs } from 'node:util';
import { sequelize } from '../server/database/models';
import { signUp } from '../server/modules/auth/users';
import User from '../server/database/models/User';
import { createArtifact } from '../server/modules/artifacts/artifacts';
import { artifactLink } from '../server/modules/artifacts/format';

/*
 * Puts a 3-frame artifact on a dev hub through createArtifact, the module artifact_create calls
 * (so the rows, the layout and the rowUpdated push are the real ones; no SQL):
 *
 *   bun scripts/seed-artifact.ts [--user <id>] [--project <id>] [--title <text>]
 *                                [--email <email> --password <password>]
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, ...) and prints
 * which one first. Run `bun run migrate` there first. --user defaults to the only user; with more
 * than one it refuses and lists them. On an empty database, --email and --password sign that
 * user up first (the same signUp the sign-up page calls), so a fresh dev hub can be logged into. The frames are three tall pages of different heights, so the
 * canvas has something to fit: a short one, a medium one and a long one (about 3000 px).
 * O(1) time and memory in the frame count (3).
 */

const { values } = parseArgs({
  options: {
    user: { type: 'string' },
    project: { type: 'string' },
    title: { type: 'string', default: 'Pause-all: three variants' },
    email: { type: 'string' },
    password: { type: 'string' },
  },
});

const page = (heading: string, color: string, sections: number): string => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif; background: #fff; color: #222; }
  header { background: ${color}; color: #fff; padding: 24px 32px; display: flex; justify-content: space-between; align-items: center; }
  button { padding: 8px 16px; border: 0; border-radius: 6px; background: #fff; color: ${color}; font-weight: 600; cursor: pointer; }
  section { padding: 32px; border-bottom: 1px solid #ddd; height: 220px; }
</style></head><body>
<header><h1>${heading}</h1><button id="pause-all">Pause all</button></header>
${Array.from({ length: sections }, (_, index) => `<section><h2>Section ${index + 1}</h2><p>Sample content for ${heading}.</p></section>`).join('\n')}
</body></html>`;

const userIdOf = async (): Promise<number> => {
  if (values.user !== undefined) return Number(values.user);
  const users = await User.findAll({ attributes: ['id', 'email'], order: [['id', 'ASC']] });
  if (users.length === 0 && values.email !== undefined && values.password !== undefined) {
    const signedUp = await signUp({ name: 'Dev', email: values.email, password: values.password });
    console.log(`Signed up ${values.email} as user ${signedUp.user.id}`);
    return signedUp.user.id;
  }
  const [only] = users;
  if (only === undefined || users.length > 1) {
    throw new Error(
      `Give --user <id>; users: ${users.map((user) => `${user.id} ${user.email}`).join(', ') || 'none'}`,
    );
  }
  return only.id;
};

console.log(`Database: ${sequelize.getDatabaseName()}`);
const userId = await userIdOf();
const made = await createArtifact(
  { userId, sessionId: null, agentId: null },
  {
    title: values.title ?? 'Pause-all: three variants',
    projectId: values.project === undefined ? null : Number(values.project),
    frames: [
      {
        label: 'A: top-bar button',
        kind: 'html',
        content: page('Variant A', '#2563eb', 2),
        width: 1280,
      },
      {
        label: 'B: sidebar button',
        kind: 'html',
        content: page('Variant B', '#059669', 6),
        width: 1280,
      },
      {
        label: 'C: floating button',
        kind: 'html',
        content: page('Variant C', '#b45309', 14),
        width: 1280,
      },
    ],
  },
);
if (!made.ok) {
  console.error(made.error.message, made.error.issues);
  process.exitCode = 1;
} else {
  console.log(`Created ${made.value.artifact.id}: ${artifactLink(made.value.artifact.id)}`);
  for (const frame of made.value.frames) console.log(`  frame ${frame.id} ${frame.label}`);
}
await sequelize.close();
