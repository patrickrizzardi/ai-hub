import { ServicesError } from './errors';

// A start that failed (instances.ts): its message says why, and `logLines` holds the container's
// last log lines, which the instance's row keeps as its failure. `instanceKept` says whether the
// instance is still there to look at (Settings › Services): false only when a first attach's
// failed start removed the instance it had made, so its lines exist only in this error.
export class ServiceStartError extends ServicesError {
  readonly logLines: ReadonlyArray<string>;

  readonly instanceKept: boolean;

  constructor(message: string, logLines: ReadonlyArray<string>, instanceKept = true) {
    super(message, 'conflict', 'startFailed');
    this.logLines = logLines;
    this.instanceKept = instanceKept;
  }
}
