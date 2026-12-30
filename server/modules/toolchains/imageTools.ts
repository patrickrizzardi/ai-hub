import type { ImageToolView } from '../../../shared/validation/Toolchains';
import { errorText } from '../../../shared/utils/errorText';

// cspell:words magick

/*
 * The versions of the tools the image ships and the Toolchains page lists under "Built into the
 * image" (docs/toolchains.md): Bun, git, curl and ImageMagick, read by running each one's version
 * command. They change only when the base image or Debian's package list does, so they are read
 * once, at the first look after the hub starts, and kept. A tool whose version could not be read
 * (not installed, did not answer in time, printed something else) is reported with the reason in
 * `error` and a null `version`, never a guessed string.
 */

const READ_TIMEOUT_MS = 5000;

interface ImageTool {
  tool: string;
  label: string;
  command: string;
  args: ReadonlyArray<string>;
  // the version in the command's output, in the first capture group
  pattern: RegExp;
}

const IMAGE_TOOLS: ReadonlyArray<ImageTool> = [
  {
    tool: 'bun',
    label: 'Bun',
    command: 'bun',
    args: ['--version'],
    pattern: /^(\d+\.\d+\.\d+\S*)\s*$/m,
  },
  {
    tool: 'git',
    label: 'git',
    command: 'git',
    args: ['--version'],
    pattern: /^git version (\S+)/m,
  },
  { tool: 'curl', label: 'curl', command: 'curl', args: ['--version'], pattern: /^curl (\S+)/m },
  {
    tool: 'magick',
    label: 'ImageMagick',
    command: 'magick',
    args: ['--version'],
    pattern: /^Version: ImageMagick (\S+)/m,
  },
];

// Runs a command and answers what it printed to stdout; rejects when it cannot start, exits
// non-zero or runs past the deadline.
export type RunCommand = (command: string, args: ReadonlyArray<string>) => Promise<string>;

const runCommand: RunCommand = async (command, args) => {
  const child = Bun.spawn([command, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: READ_TIMEOUT_MS,
  });
  const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error(`exited with code ${code}`);
  return output;
};

const readOne = async (tool: ImageTool, run: RunCommand): Promise<ImageToolView> => {
  const { tool: name, label } = tool;
  try {
    const found = tool.pattern.exec(await run(tool.command, tool.args))?.[1];
    if (found === undefined) {
      return {
        tool: name,
        label,
        version: null,
        error: `\`${tool.command} ${tool.args.join(' ')}\` printed no version the hub can read`,
      };
    }
    return { tool: name, label, version: found, error: null };
  } catch (error) {
    return {
      tool: name,
      label,
      version: null,
      error: `\`${tool.command} ${tool.args.join(' ')}\` failed: ${errorText(error)}`,
    };
  }
};

/*
 * Every image tool's version, in the page's order; never rejects. O(1): four short child
 * processes, run together.
 */
export const readImageTools = async (run: RunCommand = runCommand): Promise<Array<ImageToolView>> =>
  Promise.all(IMAGE_TOOLS.map(async (tool) => readOne(tool, run)));

let read: Promise<Array<ImageToolView>> | null = null;

// readImageTools once per process: the first caller starts it, every later one gets its answer.
export const imageTools = async (): Promise<Array<ImageToolView>> => {
  read ??= readImageTools();
  return read;
};
