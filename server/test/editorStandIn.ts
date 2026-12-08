import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * A stand-in for openvscode-server, the third-party process behind the editor proxy: it listens on
 * the unix socket and base path it is given, answers every request under the base path with JSON
 * naming the path and the request headers it received, and on a websocket sends the upgrade's
 * headers first and then echoes each JSON message back as { echo }. Both answers carry a Set-Cookie,
 * which the proxy must drop. Anything outside the base path is 404. `<base>/_write?file=<path>`
 * tries to create that file from inside the sandbox and answers { ok } or { code }, the errno
 * (EROFS for a read-only bind): the kernel's own answer for a root, which a test reads.
 * `<base>/_read?file=<path>` answers { text } with that file's text (or { code }), and
 * `<base>/_env?name=<name>` answers { value } with that variable of the server's environment.
 *
 * serveStandIn runs it in the test's own process (modules/editor/proxy.test.ts). makeStandInRoot
 * lays it out as an install the editor's launch starts inside the real sandbox
 * (modules/editor/launch.ts: <root>/node <root>/out/server-main.js and the flags): `node` is a link
 * to the Bun running the suite, which /usr inside the sandbox holds, and server-main.js is
 * serveStandIn's own code, so both run the same server.
 */

export const serveStandIn = (socket: string, base: string): ReturnType<typeof Bun.serve> =>
  Bun.serve<{ headers: Record<string, string> }>({
    unix: socket,
    fetch: (request, server) => {
      const path = new URL(request.url).pathname;
      if (path !== base && !path.startsWith(`${base}/`)) {
        return new Response('not here', { status: 404 });
      }
      if (path === `${base}/_write`) {
        // self-contained: the sandboxed copy runs this function's source text alone
        const fs = process.getBuiltinModule('node:fs');
        try {
          fs.writeFileSync(String(new URL(request.url).searchParams.get('file')), 'x');
          return Response.json({ ok: true });
        } catch (error) {
          return Response.json({ code: (error as { code?: string }).code ?? 'UNKNOWN' });
        }
      }
      if (path === `${base}/_read`) {
        const fs = process.getBuiltinModule('node:fs');
        try {
          return Response.json({
            text: fs.readFileSync(String(new URL(request.url).searchParams.get('file')), 'utf8'),
          });
        } catch (error) {
          return Response.json({ code: (error as { code?: string }).code ?? 'UNKNOWN' });
        }
      }
      if (path === `${base}/_env`) {
        return Response.json({
          value: process.env[String(new URL(request.url).searchParams.get('name'))] ?? null,
        });
      }
      const headers = Object.fromEntries(request.headers);
      if (server.upgrade(request, { data: { headers }, headers: { 'set-cookie': 'editor=1' } })) {
        return undefined;
      }
      return Response.json({ path, headers }, { headers: { 'set-cookie': 'editor=1' } });
    },
    websocket: {
      open: (ws) => {
        ws.send(JSON.stringify({ upgrade: ws.data.headers }));
      },
      message: (ws, message) => {
        ws.send(JSON.stringify({ echo: JSON.parse(String(message)) as unknown }));
      },
    },
  });

// The install folder for OPENVSCODE_ROOT, made in `root`.
export const makeStandInRoot = async (root: string): Promise<void> => {
  await mkdir(join(root, 'out'), { recursive: true });
  // the real install's mount point for the hub's presence extension (the Dockerfile makes it)
  await mkdir(join(root, 'extensions', 'hub-presence'), { recursive: true });
  await symlink(process.execPath, join(root, 'node'));
  const script = [
    'const arg = (name) => process.argv[process.argv.indexOf(name) + 1];',
    `(${serveStandIn.toString()})(arg('--socket-path'), arg('--server-base-path'));`,
  ].join('\n');
  await writeFile(join(root, 'out', 'server-main.js'), script);
};
