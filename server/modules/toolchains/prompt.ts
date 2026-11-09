import { launchLayout } from './launch';
import type { LaunchLayout, LaunchToolchains } from './launch';

/*
 * The system prompt's toolchains block for one launch (claude/platformPrompt.ts launchBlocks): what
 * the agent can run, read from the same layout its sandbox is built from (launch.ts), so every
 * name, path and version it is told is one it has. Each picked toolchain gets its versions, what
 * the plain program names run, the versioned names, its cache and whether the cache is kept; each
 * picked version the launch could not mount gets why. A project that picks none gets no block.
 *
 * The block also carries the owner's word on git: the hub owns each project's repository, so the
 * shell's git can only read it, and committing, branching, pushing, pull requests and CI are the
 * hub's git tools' (claude/tools/git.ts, whose descriptions say the same).
 */

const listed = (items: ReadonlyArray<string>): string => {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
};

const code = (name: string): string => `\`${name}\``;

export const GIT_NOTE =
  "Git: we suggest you use the hub's git tools rather than git in your shell; they give agents more control. The hub owns this project's repository, so git in your shell can only read it (status, diff, log): commits, branches, merges, pushes, pull requests and CI all go through the hub's git tools.";

const toolchainLine = (
  { definition, versions }: LaunchToolchains['mounted'][number],
  layout: LaunchLayout,
): string => {
  const numbers = versions.map(({ version }) => version);
  const programs = definition.versionedPrograms.map(({ name }) => code(name));
  const runs = programs.length === 1 ? 'runs' : 'run';
  const plain =
    versions.length > 1
      ? `${listed(programs)} ${runs} ${numbers[0] ?? ''}, the newest`
      : `${listed(programs)} ${runs} it`;
  const named = layout.versioned.get(definition.name) ?? [];
  const byName = named.length === 0 ? '' : `; ${listed(named.map(code))} run each version by name`;
  const cache = layout.caches.get(definition.name);
  const kept =
    cache?.kept === true
      ? "it is kept between this project's sessions, and every writable session of the project shares it"
      : 'this session works read-only, so it starts empty on every turn and is not kept';
  const cacheLine =
    cache === undefined || definition.cacheHolds === null
      ? ''
      : ` Its cache, ${cache.path}, holds ${definition.cacheHolds}; ${kept}.`;
  return `- **${definition.label} ${listed(numbers)}**: ${plain}${byName}.${cacheLine} ${definition.launchNote}`;
};

// The block's markdown body, or null when the project picks no toolchain.
export const toolchainsPromptText = (
  launch: LaunchToolchains,
  layout: LaunchLayout,
): string | null => {
  if (launch.mounted.length === 0 && launch.missing.length === 0) return null;
  const parts: Array<string> = [];
  if (launch.mounted.length > 0) {
    parts.push(
      [
        "This project's toolchains are installed for you, read-only (a write into one fails), with their programs on your PATH ahead of the image's own:",
        ...launch.mounted.map((one) => toolchainLine(one, layout)),
      ].join('\n'),
    );
  }
  if (launch.missing.length > 0) {
    parts.push(
      [
        'Not available in this turn, though the project picks them: they are not on your PATH and their folders are not mounted. The owner can see each one, and retry an install that failed, in Settings › Toolchains.',
        ...launch.missing.map(
          ({ label, version, reason }) =>
            `- **${label} ${version}** ${reason.replace(/[.\s]+$/, '')}.`,
        ),
      ].join('\n'),
    );
  }
  parts.push(GIT_NOTE);
  return parts.join('\n\n');
};

// The block's body for a launch whose HOME is `home`, laid out as its sandbox is (launch.ts).
export const toolchainsBlock = (launch: LaunchToolchains, home: string): string | null =>
  toolchainsPromptText(launch, launchLayout(launch, home));
