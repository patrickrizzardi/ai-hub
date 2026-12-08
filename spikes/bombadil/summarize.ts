// bombadil trace <trace> --json | bun summarize.ts : state count, pages visited, actions taken
const lines = (await Bun.stdin.text()).trim().split('\n');
const pages = new Map<string, number>();
const actionKinds = new Map<string, number>();
let stateCount = 0;
for (const line of lines) {
  const { metadata } = JSON.parse(line);
  if (!metadata?.state) continue;
  stateCount += 1;
  const path = new URL(metadata.state.url).pathname;
  pages.set(path, (pages.get(path) ?? 0) + 1);
  const kind = typeof metadata.action === 'string' ? metadata.action : Object.keys(metadata.action ?? {})[0];
  actionKinds.set(kind, (actionKinds.get(kind) ?? 0) + 1);
}
console.log(stateCount, 'states;', pages.size, 'pages:', [...pages].sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p}:${n}`).join(' '));
console.log([...actionKinds].map(([k, n]) => `${k}:${n}`).join(' '));
