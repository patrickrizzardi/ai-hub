import { ServicesError } from './errors';

// What a failed start says: why, and the container's last log lines.
export interface StartText {
  message: string;
  logLines: ReadonlyArray<string>;
}

/*
 * A start that failed (instances.ts). A shared instance's log lines can name any project on it, so
 * the error never carries them raw: `message` and `logLines` are the text anyone may read, every
 * project's user and database names replaced, and `textFor` answers what one account may read,
 * its own names kept and every other account's replaced. The start that fails makes both
 * (start.ts, instanceAccess.ts startTextsFor), while the rows that say who sees the instance are
 * still there, so whatever passes the error on (a route's answer, transport/errors.ts; a launch)
 * picks the reader's text and none can hand out the raw lines. `instanceKept` says whether the
 * instance is still there to look at (Settings › Services): false only when a first attach's
 * failed start removed the instance it had made, so its lines exist only in this error.
 */
export class ServiceStartError extends ServicesError {
  readonly logLines: ReadonlyArray<string>;

  readonly instanceKept: boolean;

  private readonly texts: ReadonlyMap<number, StartText>;

  constructor(
    text: StartText,
    {
      instanceKept = true,
      texts = new Map(),
    }: { instanceKept?: boolean; texts?: ReadonlyMap<number, StartText> } = {},
  ) {
    super(text.message, 'conflict', 'startFailed');
    this.logLines = text.logLines;
    this.instanceKept = instanceKept;
    this.texts = texts;
  }

  // What `userId` may read; anyone it was not made for (null among them) reads the anonymous text.
  textFor(userId: number | null): StartText {
    return (
      (userId === null ? undefined : this.texts.get(userId)) ?? {
        message: this.message,
        logLines: this.logLines,
      }
    );
  }

  // The same failure as `userId` reads it, its other readers' texts kept.
  forReader(userId: number): ServiceStartError {
    return new ServiceStartError(this.textFor(userId), {
      instanceKept: this.instanceKept,
      texts: this.texts,
    });
  }

  // The same failure with every reader's message rewritten (a caller's sentence added).
  withMessage(
    edit: (message: string) => string,
    instanceKept = this.instanceKept,
  ): ServiceStartError {
    const texts = new Map(
      [...this.texts].map(([userId, text]) => [userId, { ...text, message: edit(text.message) }]),
    );
    return new ServiceStartError(
      { message: edit(this.message), logLines: this.logLines },
      { instanceKept, texts },
    );
  }
}
