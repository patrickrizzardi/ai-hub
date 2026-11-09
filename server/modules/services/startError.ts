import { ServicesError } from './errors';

/*
 * A start that failed (instances.ts): its message says why, and `logLines` holds the container's
 * last log lines, which the instance's row keeps as its failure. `instanceKept` says whether the
 * instance is still there to look at (Settings › Services): false only when a first attach's failed
 * start removed the instance it had made, so its lines exist only in this error. `instanceId` is
 * the instance that failed, so the text can be scrubbed for whoever reads it
 * (instanceAccess.ts startErrorFor): a shared instance's lines can name another account's users and
 * databases.
 */
export class ServiceStartError extends ServicesError {
  readonly logLines: ReadonlyArray<string>;

  readonly instanceKept: boolean;

  readonly instanceId: number | null;

  constructor(
    message: string,
    logLines: ReadonlyArray<string>,
    instanceKept = true,
    instanceId: number | null = null,
  ) {
    super(message, 'conflict', 'startFailed');
    this.logLines = logLines;
    this.instanceKept = instanceKept;
    this.instanceId = instanceId;
  }

  // The same failure with its message and lines rewritten (a reader's scrub).
  withText(message: string, logLines: ReadonlyArray<string>): ServiceStartError {
    return new ServiceStartError(message, logLines, this.instanceKept, this.instanceId);
  }
}
