import { ServicesError } from './errors';

// A start that failed (instances.ts): its message says why, and `logLines` holds the container's
// last log lines, which the instance's row keeps as its failure.
export class ServiceStartError extends ServicesError {
  readonly logLines: ReadonlyArray<string>;

  constructor(message: string, logLines: ReadonlyArray<string>) {
    super(message, 'conflict', 'startFailed');
    this.logLines = logLines;
  }
}
