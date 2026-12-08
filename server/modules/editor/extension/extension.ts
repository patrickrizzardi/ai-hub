import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';
import {
  badgeFor,
  dotFor,
  markerFor,
  nextExpiryIn,
  parsePresenceFile,
  pausedStatus,
  statusFor,
  touchedPaths,
} from './presenceModel';
import type { PresenceSnapshot, StatusText } from './presenceModel';

/*
 * The hub's presence extension, a built-in of the editor (docs/editor.md, "Live presence in VS
 * Code"). It reads the presence file the hub writes (HUB_PRESENCE_FILE, EditorPresence.ts) and
 * shows it in VS Code's own surfaces: a badge on files (explorer, tabs, Source Control) with a dot
 * on the folders above (made here, not by VS Code's propagation, so git's colour cannot take it), an after-line marker on the line an agent last wrote, and two status bar
 * items. Everything it shows is worked out in presenceModel.ts; this file only hands it to VS Code.
 * VS Code's decorations cannot animate, so an entry simply goes when its hold runs out: a one
 * second tick re-reads the clock while any entry is live.
 *
 * It runs in the editor's server-side extension host, where fs.watch works. It watches the file's
 * folder, not the file, since the hub replaces the file by a rename.
 */

const TICK_MS = 1000;
// the marker as the approved frames draw it: green, 1px border, small, after the code
const MARKER_STYLE = {
  color: '#3ecf8e',
  margin: '0 0 0 18px',
  border: '1px solid rgba(62, 207, 142, 0.4)',
  textDecoration: 'none; padding: 0 5px; border-radius: 2px; font-size: 11.5px; opacity: 0.9',
};

const NOT_CONFIGURED = 'The editor was started without HUB_PRESENCE_FILE';

const readSnapshot = async (file: string): Promise<PresenceSnapshot> => {
  try {
    return parsePresenceFile(await readFile(file, 'utf8'));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, problem: `The presence file could not be read: ${why}` };
  }
};

const show = (item: vscode.StatusBarItem, status: StatusText | null): void => {
  if (status === null) {
    item.hide();
    return;
  }
  item.text = status.text;
  item.color = status.colour ?? undefined;
  item.tooltip = status.tooltip;
  item.show();
};

/*
 * Keeps the decoration provider registered after git's. When two providers decorate a file, VS
 * Code joins their badges and takes the colour of the one registered last, and git registers a
 * provider for each repository it opens, a while after it starts. Registered before them, this
 * extension's would lose: the ✎ would show in git's tan. So it registers again after each
 * repository git opens, which git announces after its own provider is in. Without git it registers
 * once.
 */
interface GitExports {
  getAPI: (version: 1) => { onDidOpenRepository: vscode.Event<unknown> };
}

const registerAfterGit = (
  context: vscode.ExtensionContext,
  provider: vscode.FileDecorationProvider,
): void => {
  let registered: vscode.Disposable | undefined = undefined;
  const register = (): void => {
    registered?.dispose();
    registered = vscode.window.registerFileDecorationProvider(provider);
  };
  context.subscriptions.push({
    dispose: () => {
      registered?.dispose();
    },
  });
  register();
  const git = vscode.extensions.getExtension<GitExports>('vscode.git');
  if (git === undefined) return;
  git.activate().then(
    (exports) => {
      register();
      context.subscriptions.push(exports.getAPI(1).onDidOpenRepository(register));
    },
    (error: unknown) => {
      // git failing to start is its own problem; the badges still show
      console.error('The git extension did not activate for the presence badges', error);
    },
  );
};

export const activate = (context: vscode.ExtensionContext): void => {
  const file = process.env['HUB_PRESENCE_FILE'];
  let snapshot: PresenceSnapshot =
    file === undefined ? { ok: false, problem: NOT_CONFIGURED } : { ok: false, problem: 'Reading' };
  let tick: ReturnType<typeof setInterval> | undefined = undefined;

  const changed = new vscode.EventEmitter<Array<vscode.Uri>>();
  const laneItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
  const presenceItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  const marker = vscode.window.createTextEditorDecorationType({
    after: MARKER_STYLE,
    isWholeLine: false,
  });

  const provider: vscode.FileDecorationProvider = {
    onDidChangeFileDecorations: changed.event,
    provideFileDecoration: (uri) => {
      if (!snapshot.ok || uri.scheme !== 'file') return undefined;
      const now = Date.now();
      const badge = badgeFor(snapshot.file, uri.fsPath, now);
      if (badge === null) {
        const dot = dotFor(snapshot.file, uri.fsPath, now);
        if (dot === null) return undefined;
        return new vscode.FileDecoration(
          dot.badge,
          dot.tooltip,
          new vscode.ThemeColor(`hubPresence.${dot.kind}`),
        );
      }
      return new vscode.FileDecoration(
        badge.badge,
        badge.tooltip,
        new vscode.ThemeColor(`hubPresence.${badge.kind}`),
      );
    },
  };

  const paintEditor = (editor: vscode.TextEditor, now: number): void => {
    const shown =
      snapshot.ok && editor.document.uri.scheme === 'file'
        ? markerFor(snapshot.file, editor.document.uri.fsPath, now)
        : null;
    if (shown === null) {
      editor.setDecorations(marker, []);
      return;
    }
    const line = Math.min(Math.max(shown.line, 1), editor.document.lineCount) - 1;
    const { end } = editor.document.lineAt(line).range;
    editor.setDecorations(marker, [
      { range: new vscode.Range(end, end), renderOptions: { after: { contentText: shown.text } } },
    ]);
  };

  const paintStatus = (now: number): void => {
    const active = vscode.window.activeTextEditor;
    if (!snapshot.ok) {
      show(laneItem, null);
      show(presenceItem, pausedStatus(snapshot.problem));
      return;
    }
    const shown =
      active === undefined || active.document.uri.scheme !== 'file'
        ? { lane: null, presence: null }
        : statusFor(snapshot.file, active.document.uri.fsPath, now);
    show(laneItem, shown.lane);
    show(presenceItem, shown.presence);
  };

  const repaint = (): void => {
    const now = Date.now();
    for (const editor of vscode.window.visibleTextEditors) paintEditor(editor, now);
    paintStatus(now);
    const expiring = snapshot.ok ? nextExpiryIn(snapshot.file, now) : null;
    if (expiring !== null && tick === undefined) {
      tick = setInterval(() => {
        refreshDecorations(snapshot, snapshot);
        repaint();
      }, TICK_MS);
    } else if (expiring === null && tick !== undefined) {
      clearInterval(tick);
      tick = undefined;
    }
  };

  // Tells VS Code which files' badges may have changed between two snapshots.
  const refreshDecorations = (before: PresenceSnapshot, after: PresenceSnapshot): void => {
    const paths = touchedPaths(before.ok ? before.file : null, after.ok ? after.file : null);
    if (paths.length > 0) changed.fire(paths.map((path) => vscode.Uri.file(path)));
  };

  const loadAndReport = (): void => {
    load().catch((error: unknown) => {
      console.error('The presence extension could not show the presence file', error);
    });
  };

  const load = async (): Promise<void> => {
    if (file === undefined) return;
    const before = snapshot;
    snapshot = await readSnapshot(file);
    refreshDecorations(before, snapshot);
    repaint();
  };

  context.subscriptions.push(
    changed,
    laneItem,
    presenceItem,
    marker,
    vscode.window.onDidChangeActiveTextEditor(repaint),
    vscode.window.onDidChangeVisibleTextEditors(repaint),
    { dispose: () => clearInterval(tick) },
  );

  registerAfterGit(context, provider);
  if (file === undefined) {
    repaint();
    return;
  }
  const folder = dirname(file);
  const name = basename(file);
  try {
    const watcher = watch(folder, { persistent: false }, (_event, changedName) => {
      if (changedName === null || changedName === name) loadAndReport();
    });
    watcher.on('error', (error) => {
      snapshot = { ok: false, problem: `Watching the presence folder failed: ${error.message}` };
      repaint();
    });
    context.subscriptions.push({ dispose: () => watcher.close() });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    snapshot = { ok: false, problem: `The presence folder cannot be watched: ${why}` };
  }
  loadAndReport();
};

export const deactivate = (): void => undefined;
