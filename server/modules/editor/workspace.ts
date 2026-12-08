import { mkdir, writeFile } from 'node:fs/promises';
import type { BoundRoot } from './access';
import { projectWorkspaceDir, projectWorkspaceFile } from './paths';

/*
 * The project's workspace file (docs/editor.md): a VS Code `.code-workspace` naming every attached
 * root (and, for the read-only ones, the VS Code setting that shows their files read-only), at one path for the project (paths.ts projectWorkspaceFile), the same at every launch. That
 * path is the workspace's identity to VS Code: its tabs, scroll positions and unsaved buffers are
 * kept in the browser under it, and survive a restart of the editor only if the path does too.
 *
 * The hub is the only writer. Its folder is bound read-only into the sandbox and the editor server
 * follows the file live, so a root that went away is dropped by rewriting the file with no restart.
 * The file is rewritten in place (truncated and written, never replaced by a rename): a rename over
 * a bound single file would leave the sandbox on the old inode, and in place keeps one inode for
 * every launch.
 */

const READ_ONLY_SUFFIX = ' (read-only)';

// The workspace file's text: the roots in the order given, each named after its branch.
export const renderWorkspace = (roots: ReadonlyArray<BoundRoot>): string => {
  const readOnly = roots.filter((root) => root.access === 'ro');
  return `${JSON.stringify(
    {
      folders: roots.map((root) => ({
        path: root.path,
        name: root.access === 'ro' ? `${root.branch}${READ_ONLY_SUFFIX}` : root.branch,
      })),
      // UX only, the kernel's read-only bind is the boundary: VS Code shows a read-only root's
      // files as read-only up front instead of failing on save. An absolute glob is matched as it is.
      ...(readOnly.length === 0
        ? {}
        : {
            settings: {
              'files.readonlyInclude': Object.fromEntries(
                readOnly.map((root) => [`${root.path}/**`, true]),
              ),
            },
          }),
    },
    null,
    2,
  )}\n`;
};

// Writes the project's workspace file for `roots`, making its folder when it is not there yet.
export const writeWorkspace = async (
  projectId: number,
  roots: ReadonlyArray<BoundRoot>,
): Promise<void> => {
  await mkdir(projectWorkspaceDir(projectId), { recursive: true, mode: 0o700 });
  await writeFile(projectWorkspaceFile(projectId), renderWorkspace(roots));
};
