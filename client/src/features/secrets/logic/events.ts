import type { SecretEventView } from '@shared/validation/Secret';

/*
 * The change log's lines as sentences. A line is built from names only: no event carries a value.
 * An import writes one event per variable, all at the same moment, and reads as one line.
 */

/** One piece of a sentence: plain, a name in bold, or a variable name in the mono face. */
export interface Part {
  readonly text: string;
  readonly look?: 'name' | 'variable';
}

export interface LogLine {
  /** The newest event's id, as the line's key. */
  readonly id: number;
  readonly at: string;
  readonly parts: ReadonlyArray<Part>;
}

const name = (text: string): Part => ({ text, look: 'name' });
const variable = (text: string): Part => ({ text, look: 'variable' });
const plain = (text: string): Part => ({ text });

/** What the event is about, as its sentence names it. */
const subject = (event: SecretEventView): ReadonlyArray<Part> => {
  if (event.kind === 'project') {
    return [variable(event.envName ?? event.name)];
  }
  if (event.kind === 'git') {
    return [plain('the '), name('GitHub token')];
  }
  return [plain('the token for '), name(event.name)];
};

// a service secret's name as the hub writes it (attachmentRows.ts): `<service> <version> password
// (attachment <id>)`; the row id means nothing to the owner
const SERVICE_SECRET = /^(.+) password \(attachment \d+\)$/;

/** A service password's line: the hub made it with an attachment, and took it away with one. */
const serviceSentence = (event: SecretEventView, where: Part): ReadonlyArray<Part> => {
  const service = SERVICE_SECRET.exec(event.name)?.[1] ?? event.name;
  const verbs: Partial<Record<SecretEventView['action'], string>> = {
    created: 'made',
    replaced: 'replaced',
    deleted: 'removed',
  };
  return [
    plain(`The hub ${verbs[event.action] ?? 'changed'} the password for `),
    name(service),
    ...(event.projectId === null ? [] : [plain(' in '), where]),
  ];
};

/** A line about something the owner did: every kind but a service password. */
const ownerSentence = (event: SecretEventView, count: number, where: Part): ReadonlyArray<Part> => {
  const inProject = event.kind === 'project' ? [plain(' in '), where] : [];
  switch (event.action) {
    case 'created':
      if (event.kind === 'model') {
        return [plain('You added the account '), name(event.name)];
      }
      return [
        plain('You added '),
        ...subject(event),
        ...(event.kind === 'project' ? [plain(' to '), where] : []),
      ];
    case 'replaced':
      return event.kind === 'project'
        ? [plain('You replaced the value of '), ...subject(event), ...inProject]
        : [plain('You replaced '), ...subject(event)];
    case 'renamed':
      return [
        plain('You renamed '),
        name(event.previousName ?? event.name),
        plain(' to '),
        name(event.name),
        ...inProject,
      ];
    case 'expiry-changed':
      return [plain('You changed the expiry of '), ...subject(event), ...inProject];
    case 'deleted':
      if (event.kind === 'model') {
        return [plain('You deleted the account '), name(event.name)];
      }
      return [
        plain('You deleted '),
        ...subject(event),
        ...(event.kind === 'project' ? [plain(' from '), where] : []),
      ];
    case 'imported':
      return count === 1
        ? [plain('You imported '), ...subject(event), plain(' into '), where]
        : [plain(`You imported ${count} variables into `), where];
    case 'tested':
      return [plain('You tested '), ...subject(event)];
    case 'assigned':
      return [plain('You moved '), where, plain(' to '), name(event.name)];
    case 'unassigned':
      return [
        plain('You moved '),
        where,
        plain(' off '),
        name(event.name),
        plain(', back to the default'),
      ];
    case 'made-plain':
      return [
        plain('You made '),
        ...subject(event),
        ...inProject,
        plain(' plain config: agents’ output no longer hides it'),
      ];
    case 'made-secret':
      return [
        plain('You made '),
        ...subject(event),
        ...inProject,
        plain(' a secret: agents’ output now hides it'),
      ];
    default:
      return [plain('You changed '), ...subject(event)];
  }
};

const sentence = (
  event: SecretEventView,
  count: number,
  project: (id: number | null) => string,
): ReadonlyArray<Part> => {
  const where = name(project(event.projectId));
  return event.kind === 'service'
    ? serviceSentence(event, where)
    : ownerSentence(event, count, where);
};

/**
 * The log's events, newest first, as lines: an import's events (same moment, same project) are one
 * line. `project` names a project by id, for the lines about one.
 */
export const logLines = (
  events: ReadonlyArray<SecretEventView>,
  project: (id: number | null) => string,
): Array<LogLine> => {
  const lines: Array<{ first: SecretEventView; count: number }> = [];
  for (const event of events) {
    const last = lines.at(-1);
    if (
      last !== undefined &&
      event.action === 'imported' &&
      last.first.action === 'imported' &&
      last.first.at === event.at &&
      last.first.projectId === event.projectId
    ) {
      last.count += 1;
    } else {
      lines.push({ first: event, count: 1 });
    }
  }
  return lines.map(({ first, count }) => ({
    id: first.id,
    at: first.at,
    parts: sentence(first, count, project),
  }));
};
