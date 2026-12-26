import type { Dialer } from './dial';
import type { RowAnswer } from './answer';
import type { QueryLimits } from './limits';
import type { DatabaseTarget } from './target';

export interface DriverCall<Answer> {
  result: Promise<Answer>;
  stop: () => Promise<void>;
}

export type SqlDriver = (
  target: DatabaseTarget,
  dialer: Dialer,
  sql: string,
  limits: QueryLimits,
) => DriverCall<RowAnswer>;
