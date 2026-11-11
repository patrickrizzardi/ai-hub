import { ServicesError } from './errors';

// What a failed start says: why, and the container's last log lines.
export interface StartText {
  message: string;
  logLines: ReadonlyArray<string>;
}

/*
 * A start that failed (instances.ts): why, and the container's last log lines, both scrubbed of
 * the instance's admin password and of every password its start hooks held (containers.ts
 * stopFailed). The instance is one project's, so its lines name only that project's users and
 * databases, and whatever passes the error on (a route's answer, transport/errors.ts; a launch)
 * hands it to that project's owner. `instanceKept` says whether the instance is still there to
 * look at (Settings › Services): false only when a first attach's failed start removed the
 * instance it had made, so its lines exist only in this error.
 */
export class ServiceStartError extends ServicesError {
  readonly logLines: ReadonlyArray<string>;

  readonly instanceKept: boolean;

  constructor(text: StartText, { instanceKept = true }: { instanceKept?: boolean } = {}) {
    super(text.message, 'conflict', 'startFailed');
    this.logLines = text.logLines;
    this.instanceKept = instanceKept;
  }

  // The same failure with its message rewritten (a caller's sentence added).
  withMessage(
    edit: (message: string) => string,
    instanceKept = this.instanceKept,
  ): ServiceStartError {
    return new ServiceStartError(
      { message: edit(this.message), logLines: this.logLines },
      { instanceKept },
    );
  }
}
