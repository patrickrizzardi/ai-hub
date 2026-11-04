import {
  isReservedEnvName,
  SECRET_IMPORT_MAX_ITEMS,
  SECRET_VALUE_MAX_BYTES,
} from '@shared/validation/Secret';

import type { EnvVariable } from './envFile';
import { envNameProblem, friendlyNameFrom } from './envName';

/*
 * What the import preview shows for each variable a pasted .env file holds, judged against the
 * project's secrets before anything is sent. The hub judges every item again on import; this only
 * decides what is ticked and why some cannot be.
 *
 *  - new       no secret of the project has the name: ticked, sent as `create` with its friendly name
 *  - replace   the project has one: ticked, sent as `replace`, which keeps its name and expiry
 *  - server    looks like a server setting (a port, a host): unticked but can be ticked, since a
 *              project secret only reaches that project's sessions and changes nothing about the hub
 *  - empty     no value in the file: cannot be imported
 *  - reserved  a name the hub or the agent sandbox sets: cannot be imported
 *  - invalid   not a variable name the hub takes, or a value too long or holding a NUL character:
 *              cannot be imported
 */

export type ImportStatus = 'new' | 'replace' | 'server' | 'empty' | 'reserved' | 'invalid';

export interface ImportRow {
  readonly envName: string;
  readonly value: string;
  readonly status: ImportStatus;
  /** Whether the row can be ticked at all. */
  readonly importable: boolean;
  /** Whether it starts ticked. */
  readonly ticked: boolean;
  /** Why it is skipped or left unticked; null for a plain new or replace row. */
  readonly reason: string | null;
  /** The friendly name a new row is given, which the owner can change before importing. */
  readonly suggestedName: string;
}

/** What the project already holds under a variable name, for the "Becomes" column. */
export interface ExistingSecret {
  readonly envName: string;
  readonly name: string;
}

const portName = /(^|_)PORT$/;
const hostName = /^(HOST|HOSTNAME)$|_HOST$/;

/** Whether the name reads as a server setting rather than something an agent would use. */
const serverSetting = (envName: string): string | null => {
  if (portName.test(envName)) {
    return 'Left unticked: it looks like a port';
  }
  if (hostName.test(envName)) {
    return 'Left unticked: it looks like a server address';
  }
  return null;
};

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

const valueProblem = (value: string): string | null => {
  if (byteLength(value) > SECRET_VALUE_MAX_BYTES) {
    return `Longer than the ${SECRET_VALUE_MAX_BYTES / 1024} KB a value may be`;
  }
  return value.includes('\0') ? 'Holds a NUL character, which no variable can carry' : null;
};

const row = (variable: EnvVariable, status: ImportStatus, reason: string | null): ImportRow => {
  const importable = status === 'new' || status === 'replace' || status === 'server';
  return {
    envName: variable.envName,
    value: variable.value,
    status,
    importable,
    ticked: status === 'new' || status === 'replace',
    reason,
    suggestedName: friendlyNameFrom(variable.envName),
  };
};

export const classifyImport = (
  variables: ReadonlyArray<EnvVariable>,
  existing: ReadonlyArray<ExistingSecret>,
): Array<ImportRow> => {
  const held = new Set(existing.map((secret) => secret.envName));
  return variables.map((variable) => {
    const { envName, value } = variable;
    if (isReservedEnvName(envName)) {
      return row(variable, 'reserved', 'The hub or the agent sandbox sets this name');
    }
    const nameProblem = envNameProblem(envName);
    if (nameProblem !== null) {
      return row(variable, 'invalid', nameProblem);
    }
    if (value.trim() === '') {
      return row(variable, 'empty', 'No value in the file');
    }
    const tooBig = valueProblem(value);
    if (tooBig !== null) {
      return row(variable, 'invalid', tooBig);
    }
    if (held.has(envName)) {
      return row(variable, 'replace', null);
    }
    const setting = serverSetting(envName);
    return setting === null ? row(variable, 'new', null) : row(variable, 'server', setting);
  });
};

/**
 * Why a tick count cannot be sent, or null when it can: one import takes at most 200 variables
 * (SECRET_IMPORT_MAX_ITEMS), and the hub refuses the whole request over that, so the button waits.
 */
export const importCapProblem = (ticked: number): string | null =>
  ticked > SECRET_IMPORT_MAX_ITEMS
    ? `${ticked} are ticked, and one import takes at most ${SECRET_IMPORT_MAX_ITEMS}. Untick some and import the rest next.`
    : null;
