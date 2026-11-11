import type {
  AttachmentPatch,
  AttachmentView,
  EnvValueKind,
} from '@shared/validation/ServiceAttachment';

import { listNames } from '../../secrets/logic/format';

/*
 * What the edit dialog collects, and what it sends. The draft holds only the owner's changes; the
 * attachment as the hub holds it is read from the cache, so a push while the dialog is open shows
 * at once and the draft never goes stale against it. `patchOf` is the one place a draft becomes a
 * request, and it returns where each part sits in the request, so a refusal's path (`rename.1`,
 * `add.0.envName`, `removeDatabases.0`) is put back at the control it came from.
 */

/** A variable the owner is adding: its name, what it carries, and for a database or URL which one. */
export interface NewVariable {
  readonly envName: string;
  readonly carries: EnvValueKind;
  /** The database a `database` or `url` variable carries; null for the others. */
  readonly database: string | null;
  /** The friendly name the Secrets page lists it under; null lists it by its variable. */
  readonly label: string | null;
}

export interface EditDraft {
  /** New database names, in the order typed; an empty one is still being typed. */
  readonly addedDatabases: ReadonlyArray<string>;
  /** Databases the attachment has that the owner marked for removal. */
  readonly removedDatabases: ReadonlyArray<string>;
  /** A variable's new name, by its entry id; an entry left alone has none. */
  readonly renames: Readonly<Record<number, string>>;
  readonly addedVariables: ReadonlyArray<NewVariable>;
  /** Entry ids of extra variables marked for removal. */
  readonly removedVariables: ReadonlyArray<number>;
}

export const emptyDraft: EditDraft = {
  addedDatabases: [],
  removedDatabases: [],
  renames: {},
  addedVariables: [],
  removedVariables: [],
};

/** Whether a variable of this kind names one of the attachment's databases. */
export const takesDatabase = (carries: EnvValueKind): boolean =>
  carries === 'database' || carries === 'url';

/** The name an entry will have: the draft's, else the one it has. */
export const nameOf = (
  entry: AttachmentView['env'][number],
  renames: EditDraft['renames'],
): string => renames[entry.id] ?? entry.envName;

/** A request, and the place of each of its renames and adds, for putting a refusal back. */
export interface BuiltPatch {
  readonly patch: AttachmentPatch;
  /** The entry id each `rename.<i>` stands for. */
  readonly renamed: ReadonlyArray<number>;
  /** The index in the draft's added variables each `add.<i>` stands for. */
  readonly added: ReadonlyArray<number>;
}

/** The request for a draft: only what changed. */
export const patchOf = (attachment: AttachmentView, draft: EditDraft): BuiltPatch => {
  const removing = new Set(draft.removedVariables);
  const renames = attachment.env.filter(
    (entry) =>
      !removing.has(entry.id) &&
      draft.renames[entry.id] !== undefined &&
      draft.renames[entry.id] !== entry.envName,
  );
  const adds = draft.addedVariables.flatMap((variable, index) =>
    variable.envName.trim() === '' ? [] : [{ variable, index }],
  );
  const names = draft.addedDatabases.map((name) => name.trim()).filter((name) => name !== '');
  return {
    patch: {
      ...(renames.length === 0
        ? {}
        : {
            rename: renames.map((entry) => ({
              id: entry.id,
              envName: draft.renames[entry.id] ?? entry.envName,
            })),
          }),
      ...(adds.length === 0
        ? {}
        : {
            add: adds.map(({ variable }) => ({
              envName: variable.envName.trim(),
              carries: variable.carries,
              ...(takesDatabase(variable.carries) && variable.database !== null
                ? { database: variable.database }
                : {}),
              ...(variable.label === null ? {} : { label: variable.label }),
            })),
          }),
      ...(draft.removedVariables.length === 0 ? {} : { remove: [...draft.removedVariables] }),
      ...(names.length === 0 ? {} : { addDatabases: names }),
      ...(draft.removedDatabases.length === 0
        ? {}
        : { removeDatabases: [...draft.removedDatabases] }),
    },
    renamed: renames.map((entry) => entry.id),
    added: adds.map(({ index }) => index),
  };
};

/** Whether the draft changes anything, so Save has something to send. */
export const hasChanges = (attachment: AttachmentView, draft: EditDraft): boolean =>
  Object.keys(patchOf(attachment, draft).patch).length > 0;

/**
 * The variables that still carry `database` once the draft is applied: the entries kept (by the name
 * the draft gives them) and the new ones pointed at it. The hub refuses removing a database while
 * any is left, so the dialog says so before sending.
 */
export const carriersOf = (
  attachment: AttachmentView,
  draft: EditDraft,
  database: string,
): Array<string> => {
  const removing = new Set(draft.removedVariables);
  return [
    ...attachment.env
      .filter((entry) => entry.database === database && !removing.has(entry.id))
      .map((entry) => nameOf(entry, draft.renames)),
    ...draft.addedVariables
      .filter(
        (variable) =>
          takesDatabase(variable.carries) &&
          (variable.database ?? attachment.databases[0]) === database,
      )
      .map((variable) => variable.envName.trim())
      .filter((name) => name !== ''),
  ];
};

/**
 * The sentence under a database marked for removal while variables still carry it, as the hub words
 * its refusal: a variable's database cannot be changed, so the way on is removing it.
 */
export const carriedLine = (database: string, carriers: ReadonlyArray<string>): string =>
  `${listNames(carriers)} still ${carriers.length === 1 ? 'carries' : 'carry'} ${database}. Remove ${carriers.length === 1 ? 'that variable' : 'those variables'} here (you can add one for another database), then drop the database.`;

/**
 * What a variable of `carries` reads in a session when it names `database`, from the attachment's own
 * default variable of that kind: the same text with the database it carries swapped (a URL ends with
 * its database; a session-scoped one keeps its `_s…`). Null for a kind the attachment has no
 * default for, and for the passwords, which have no value to show.
 */
export const previewFor = (
  attachment: AttachmentView,
  carries: EnvValueKind,
  database: string | null,
): string | null => {
  const base = attachment.env.find((entry) => entry.isDefault && entry.carries === carries);
  if (base?.preview === null || base?.preview === undefined) {
    return null;
  }
  if (!takesDatabase(carries) || base.database === null || database === null) {
    return base.preview;
  }
  const at = base.preview.lastIndexOf(base.database);
  return at === -1
    ? base.preview
    : `${base.preview.slice(0, at)}${database}${base.preview.slice(at + base.database.length)}`;
};

/** The value kinds the attachment can add a variable for: those its default variables carry. */
export const addableKinds = (attachment: AttachmentView): Array<EnvValueKind> => [
  ...new Set(attachment.env.filter((entry) => entry.isDefault).map((entry) => entry.carries)),
];

/** Where each refusal path of a patch belongs, once the built patch's places are known. */
export interface Placed {
  /** Messages by the existing entry they are about. */
  readonly entries: ReadonlyMap<number, string>;
  /** Messages by the new variable (its index in the draft) they are about. */
  readonly variables: ReadonlyMap<number, string>;
  /** Messages by the new database's index in the typed list. */
  readonly addedDatabases: ReadonlyMap<number, string>;
  /** Messages by the existing database being removed. */
  readonly removedDatabases: ReadonlyMap<string, string>;
}

/** Puts each field message of a refusal at the control of the draft it names. */
export const placeRefusals = (
  built: BuiltPatch,
  draft: EditDraft,
  fields: ReadonlyMap<string, string>,
): Placed => {
  const entries = new Map<number, string>();
  const variables = new Map<number, string>();
  const addedDatabases = new Map<number, string>();
  const removedDatabases = new Map<string, string>();
  const typed = draft.addedDatabases
    .map((name, index) => ({ name: name.trim(), index }))
    .filter(({ name }) => name !== '');
  for (const [path, message] of fields) {
    const [head, at] = path.split('.');
    const index = Number(at);
    if (head === 'rename') {
      const id = built.renamed[index];
      if (id !== undefined) entries.set(id, message);
    } else if (head === 'add') {
      const place = built.added[index];
      if (place !== undefined) variables.set(place, message);
    } else if (head === 'addDatabases') {
      const place = typed[index];
      if (place !== undefined) addedDatabases.set(place.index, message);
    } else if (head === 'removeDatabases') {
      const name = draft.removedDatabases[index];
      if (name !== undefined) removedDatabases.set(name, message);
    }
  }
  return { entries, variables, addedDatabases, removedDatabases };
};
