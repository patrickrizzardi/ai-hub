import * as v from 'valibot';

import { describeFailure } from '@/lib/failure';
import { ErrorResponseSchema } from '@shared/validation/ErrorResponse';
import { MAX_TOOLCHAIN_VERSIONS, toolchainsErrorCodes } from '@shared/validation/Toolchains';
import type {
  ToolchainFailure,
  ToolchainsErrorCode,
  ToolchainVersionView,
  ToolchainView,
} from '@shared/validation/Toolchains';

import { catalogText } from './catalogText';
import { nameList } from './format';

/*
 * What the hub's refusals and a failed install say, in the words the Toolchains screens use. The
 * hub's answer carries a stable `code` (shared/validation/Toolchains.ts `toolchainsErrorCodes`) and
 * a message written for its own logs and for an agent's prompt. Each code the owner can reach from
 * a screen is worded here against the row it was pressed on; any other (a held version names its
 * running sessions, which only the hub knows) shows the hub's own message.
 */

/** The stable code a refusal carried, or null for one with none (a dropped connection). */
export const refusalCode = (error: unknown): ToolchainsErrorCode | null => {
  if (!(error instanceof Error) || !('body' in error)) {
    return null;
  }
  const parsed = v.safeParse(ErrorResponseSchema, error.body);
  const code: string | undefined = parsed.success ? parsed.output.code : undefined;
  return toolchainsErrorCodes.find((known) => known === code) ?? null;
};

type Users = ToolchainVersionView['usedBy'];

/** The projects that pick any version of the toolchain, each once, in the order the rows list them. */
export const projectsUsing = (toolchain: ToolchainView): Users => {
  const seen = new Map<number, Users[number]>();
  for (const version of toolchain.versions) {
    for (const project of version.usedBy) {
      seen.set(project.projectId, project);
    }
  }
  return [...seen.values()];
};

const its = (users: Users): string => (users.length === 1 ? 'its' : 'their');

/**
 * Why a version cannot leave the list while projects pick it, as the row's line says it and (with
 * "In use: " in front) the blocked button's tip: "Storefront and Game server pick 22.11.0, so it
 * can't leave the list. Take it off their Toolchains tab first."
 */
export const inUseReason = (version: string, users: Users): string =>
  `${nameList(users.map(({ name }) => name))} ${users.length === 1 ? 'picks' : 'pick'} ${version}, so it can’t leave the list. Take it off ${its(users)} Toolchains tab first.`;

/** The vendor's answer that it has no such version, as the dialog's field says it. */
export const notOnVendorWords = (toolchain: ToolchainView, version: string): string => {
  const { name, vendor } = catalogText(toolchain);
  return `${name} ${version} isn’t on ${vendor}. Check the number on the releases page, then try again.`;
};

/**
 * The words for a refusal of something done to one toolchain or one of its versions. A code with
 * no words here, or whose words need a name the row no longer has (a race with a push), falls back
 * to the hub's message.
 */
export const refusalWords = (
  error: unknown,
  toolchain: ToolchainView,
  version?: string,
): string => {
  const { name, examples } = catalogText(toolchain);
  const users = projectsUsing(toolchain);
  const using = toolchain.versions.find((held) => held.version === version)?.usedBy ?? [];
  const shown = version ?? 'That version';
  const words: Partial<Record<ToolchainsErrorCode, string | null>> = {
    toolchainInUse:
      users.length === 0
        ? null
        : `${name} can’t be turned off: ${nameList(users.map((project) => project.name))} ${users.length === 1 ? 'picks versions' : 'pick versions'} of it. Take ${name} off ${its(users)} Toolchains tab, then try again.`,
    versionNotFound: notOnVendorWords(toolchain, shown),
    versionAlreadyAllowed: `${shown} is already on the list.`,
    tooManyVersions: `${name} allows at most ${MAX_TOOLCHAIN_VERSIONS} versions. Remove one first.`,
    versionInvalid: `${shown} isn’t a ${name} version number. Use just the number${examples[0] === undefined ? '' : `, such as ${examples[0]}`}.`,
    versionInUse: using.length === 0 || version === undefined ? null : inUseReason(version, using),
  };
  const code = refusalCode(error);
  return (code === null ? null : words[code]) ?? describeFailure(error).message;
};

export interface FailureWords {
  /** The red line under the badge: "Checksum mismatch". */
  readonly title: string;
  /** What it means for the projects that pick the version, and what to do. */
  readonly advice: string;
}

const titles: Record<ToolchainFailure['code'], string> = {
  versionNotFound: 'Version not found',
  checksumMismatch: 'Checksum mismatch',
  unverifiable: 'Could not be checked',
  hostRefused: 'Download refused',
  vendorFailed: 'Download failed',
  archiveRefused: 'Archive refused',
  notHubInstall: 'Not installed by the hub',
  noDiskSpace: 'Not enough disk space',
  installFailed: 'Install failed',
};

const nextSteps = (code: ToolchainFailure['code'], vendor: string): string => {
  switch (code) {
    case 'versionNotFound':
      return `${vendor} has no such version. Check the number on the releases page, then remove it from the list.`;
    case 'checksumMismatch':
      return 'Retry downloads it again; if the two checksums differ again, don’t use this version.';
    case 'unverifiable':
      return `${vendor} gives nothing to check the download against, so it is not installed. Retry asks again; if it still can’t be checked, don’t use this version.`;
    case 'hostRefused':
      return `The download was sent to a host ${vendor} does not list, so it was stopped. Retry asks again; if it happens again, don’t use this version.`;
    case 'vendorFailed':
      return `Retry downloads it again. If ${vendor} is down, try again later.`;
    case 'archiveRefused':
      return 'The download holds something an install is not allowed to hold, so nothing was kept. Don’t use this version.';
    case 'notHubInstall':
      return 'Something else is already in this version’s place in the cache, and the hub did not put it there. Remove files clears it, then the next use installs it.';
    case 'noDiskSpace':
      return 'Free space with Remove files on a version nobody uses, then press Retry.';
    case 'installFailed':
      return 'The hub’s log has the details. Retry tries again.';
    default:
      return 'Retry tries again.';
  }
};

/**
 * A failed install in words: the title, and one paragraph that says who is without the toolchain
 * until it installs (the projects that pick the version, when any do) and what to do next. What the
 * hub found goes beside it as written (`failure.message`).
 */
export const failureWords = (
  failure: ToolchainFailure,
  toolchain: ToolchainView,
  users: Users,
): FailureWords => {
  const { name, vendor } = catalogText(toolchain);
  let without = '';
  if (users.length === 1 && users[0] !== undefined) {
    without = `${users[0].name}’s sessions have no ${name} until this installs. `;
  } else if (users.length > 1) {
    without = `Sessions in ${nameList(users.map((project) => project.name))} have no ${name} until this installs. `;
  }
  return { title: titles[failure.code], advice: `${without}${nextSteps(failure.code, vendor)}` };
};
