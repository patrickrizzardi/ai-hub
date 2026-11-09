// Runs the installer's own post-unpack check (server/modules/toolchains/tree.ts checkTree) over
// each tool's unpacked tree, and lists what it refuses. Run: bun check-trees.ts <root>...
import { lstatSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { checkTree } from '../../../server/modules/toolchains/tree';

const absoluteLinks = (root: string): Array<string> => {
  const found: Array<string> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(path);
        if (target.startsWith('/')) found.push(`${path.slice(root.length)} -> ${target}`);
      } else if (stat.isDirectory()) walk(path);
    }
  };
  walk(root);
  return found;
};

for (const root of process.argv.slice(2)) {
  const started = performance.now();
  try {
    checkTree(root, root);
    console.log(`PASS ${root} (${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
    console.log(`REFUSED ${root}: ${(error as Error).message.split('\n')[0]}`);
    const links = absoluteLinks(root);
    console.log(`  absolute symlinks: ${links.length}`);
    for (const link of links.slice(0, 6)) console.log(`    ${link}`);
  }
}
