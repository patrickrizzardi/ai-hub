import type {
  AttachmentView,
  EnvValueKind,
  ServiceVariableView,
} from '@shared/validation/ServiceAttachment';

/*
 * The variables a project takes from its services, as the Secrets lists show them (GET
 * /secrets/service-variables), kept in step with the attachments: an attachment saved or pushed
 * brings its variables with it, so a rename or an added variable shows in the lists with no refetch.
 */

/** What each value kind is called where a variable is tagged with its source ("Postgres 17 · URL"). */
export const carriesLabel: Record<EnvValueKind, string> = {
  host: 'Host',
  port: 'Port',
  user: 'User',
  password: 'Password',
  database: 'Database',
  url: 'URL',
  adminUser: 'Admin user',
  adminPassword: 'Admin password',
};

/** Whether the kind is a password: the hub makes it and never shows it, so there is no value. */
export const isPassword = (carries: EnvValueKind): boolean =>
  carries === 'password' || carries === 'adminPassword';

const differs = (before: ServiceVariableView, entry: AttachmentView['env'][number]): boolean =>
  before.envName !== entry.envName ||
  before.label !== entry.label ||
  before.carries !== entry.carries ||
  before.database !== entry.database;

/**
 * The variables of one attachment as the list holds them. A variable the list already held keeps its
 * created day, and its updated day unless the attachment changed it; a new one is dated with the
 * attachment.
 */
export const variablesOf = (
  attachment: AttachmentView,
  held: ReadonlyArray<ServiceVariableView>,
): Array<ServiceVariableView> =>
  attachment.env.map((entry) => {
    const before = held.find((row) => row.id === entry.id);
    return {
      source: 'service',
      id: entry.id,
      projectId: attachment.projectId,
      envName: entry.envName,
      label: entry.label,
      carries: entry.carries,
      database: entry.database,
      isDefault: entry.isDefault,
      preview: entry.preview,
      attachment: {
        id: attachment.id,
        service: attachment.service,
        label: attachment.label,
        version: attachment.version,
        scope: attachment.scope,
      },
      lastUsedAt: attachment.lastUsedAt,
      createdAt: before?.createdAt ?? attachment.updatedAt,
      updatedAt:
        before === undefined || differs(before, entry) ? attachment.updatedAt : before.updatedAt,
    };
  });

const order = (a: ServiceVariableView, b: ServiceVariableView): number =>
  a.attachment.id - b.attachment.id || a.id - b.id;

/** The list with one attachment's variables replaced by those it has now, in the hub's order. */
export const mergeVariables = (
  list: ReadonlyArray<ServiceVariableView> | undefined,
  attachment: AttachmentView,
): Array<ServiceVariableView> | undefined =>
  list === undefined
    ? undefined
    : [
        ...list.filter((row) => row.attachment.id !== attachment.id),
        ...variablesOf(attachment, list),
      ].sort(order);

/** The list without a removed attachment's variables, which went with it. */
export const dropVariables = (
  list: ReadonlyArray<ServiceVariableView> | undefined,
  attachmentId: number,
): Array<ServiceVariableView> | undefined =>
  list?.filter((row) => row.attachment.id !== attachmentId);

/** "Postgres 17 · URL": where a variable's value comes from. */
export const sourceTag = (variable: ServiceVariableView): string =>
  `${variable.attachment.label} ${variable.attachment.version} · ${carriesLabel[variable.carries]}`;
