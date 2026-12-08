import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { PRESENCE_FILE_NAME } from '../../../shared/validation/EditorPresence';

/*
 * Where the Editor's files live (docs/editor.md). Each is read on every call, so a test can point it
 * at a scratch directory.
 *
 *  - OPENVSCODE_ROOT (default /opt/openvscode-server): the VS Code server the image unpacks
 *    (Dockerfile), root-owned and bound into every editor's sandbox read-only;
 *  - EDITOR_SCRATCH_ROOT (default <tmpdir>/hub-editors): one scratch directory per running editor
 *    (its HOME, /tmp, egress sockets, its own socket and its user-data folder, settings.ts), all
 *    removed when it stops and swept at the
 *    hub's start (editors.ts sweepEditorScratch), since a crash leaves them behind;
 *  - EDITOR_DATA_ROOT (default /editor-data, a volume in compose.yml): what an editor keeps between
 *    launches, one folder per project: <root>/<projectId>/extensions, and <root>/<projectId>/workspace
 *    with the workspace file (workspace.ts). Only that project's editor gets them, so an extension
 *    one project's code installed never runs in another project. The project folder itself is never
 *    bound in, only the two folders under it, so code in the editor cannot replace either with a
 *    link; the workspace folder is bound read-only, since the hub alone decides the roots;
 *  - <root>/<projectId>/presence: the presence file (presence/presenceFile.ts), one JSON file the
 *    hub rewrites and the editor's extension reads; its folder is bound read-only likewise;
 *  - <root>/builtin: the hub's own VS Code extension, built from the repository
 *    (extension/build.ts) and bound read-only into every editor as a built-in extension.
 */

const absolute = (name: string, fallback: string): string => {
  const path = resolve(Bun.env[name] ?? fallback);
  if (!isAbsolute(path) || dirname(path) === path) {
    throw new Error(`${name} must be an absolute path other than the filesystem root`);
  }
  return path;
};

export const editorServerRoot = (): string => absolute('OPENVSCODE_ROOT', '/opt/openvscode-server');

export const editorScratchRoot = (): string =>
  absolute('EDITOR_SCRATCH_ROOT', join(tmpdir(), 'hub-editors'));

export const editorDataRoot = (): string => absolute('EDITOR_DATA_ROOT', '/editor-data');

export const projectEditorData = (projectId: number): string => {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    throw new Error("An editor's data belongs to a project id");
  }
  return join(editorDataRoot(), String(projectId));
};

export const projectExtensions = (projectId: number): string =>
  join(projectEditorData(projectId), 'extensions');

// The folder holding the project's workspace file, at the same path at every launch: VS Code keys
// the browser-held state of a workspace (open tabs, unsaved buffers) by that file's path.
export const projectWorkspaceDir = (projectId: number): string =>
  join(projectEditorData(projectId), 'workspace');

export const projectWorkspaceFile = (projectId: number): string =>
  join(projectWorkspaceDir(projectId), 'project.code-workspace');

// The folder holding the project's presence file, bound into its editor read-only. A folder, not
// the file: a rename over a bound single file would leave the sandbox on the old inode.
export const projectPresenceDir = (projectId: number): string =>
  join(projectEditorData(projectId), 'presence');

export const projectPresenceFile = (projectId: number): string =>
  join(projectPresenceDir(projectId), PRESENCE_FILE_NAME);

// Where the built presence extension is kept, one folder per build (extension/build.ts).
export const builtinExtensionsDir = (): string => join(editorDataRoot(), 'builtin');

// The name of the presence extension's folder among the server's built-in extensions.
const PRESENCE_EXTENSION_FOLDER = 'hub-presence';

// The folder the VS Code server scans for its built-in extensions, and the folder inside it the
// presence extension is bound onto. The image makes it (Dockerfile), since a mount point cannot be
// made inside the read-only bind of the server's install.
export const presenceExtensionMount = (): string =>
  join(editorServerRoot(), 'extensions', PRESENCE_EXTENSION_FOLDER);
