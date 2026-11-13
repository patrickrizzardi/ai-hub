import * as v from 'valibot';

/*
 * The Claude plan's usage windows, as the CLI last reported them for an account: how much of the
 * rolling 5-hour window and of the 7-day window is used, and when each resets. Each Claude account
 * has its own: a turn reports the figures of the account it runs on. GET /api/v1/plan-limits
 * answers PlanLimitsAnswer below, and a `rowUpdated` message of kind `planLimits` carries the same
 * shape, with the account's id, when a run reports new figures (RowUpdated.ts).
 *
 *  - fiveHour, sevenDay  null when the CLI's report did not name that window: a window the plan
 *                        does not limit is shown as no limit, never as 0%
 *  - percent             0 to 100, rounded to a whole number
 *  - resetsAt            ISO time the window resets, null when not reported
 *  - measuredAt          ISO time the hub read the report
 */
const WindowSchema = v.object({
  percent: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100)),
  resetsAt: v.nullable(v.string()),
});

export const PlanLimitsSchema = v.object({
  fiveHour: v.nullable(WindowSchema),
  sevenDay: v.nullable(WindowSchema),
  measuredAt: v.string(),
});

export type PlanWindow = v.InferOutput<typeof WindowSchema>;
export type PlanLimits = v.InferOutput<typeof PlanLimitsSchema>;

/*
 * What GET /api/v1/plan-limits answers:
 *  - limits    the newest report among all the user's accounts (null until a run has reported
 *              one): what the top bar's meters show today, kept as it was
 *  - accounts  every account of the user, oldest first, each with its own figures (null until a
 *              run on it has reported them), for meters that show one account
 */
export interface AccountPlanLimits {
  readonly id: number;
  readonly name: string;
  readonly isDefault: boolean;
  readonly limits: PlanLimits | null;
}

export interface PlanLimitsAnswer {
  readonly limits: PlanLimits | null;
  readonly accounts: ReadonlyArray<AccountPlanLimits>;
}

/*
 * The history of an account's windows (server/modules/claude/planLimitHistory.ts): one report per
 * change of a window's figures, newest first.
 *  - window      which window the figures are for
 *  - percent     0 to 100, as the report gave it
 *  - resetsAt    ISO time the window resets, null when not reported
 *  - measuredAt  ISO time the hub read the report
 */
export type PlanWindowName = 'fiveHour' | 'sevenDay';

export interface PlanLimitReport {
  readonly id: number;
  readonly window: PlanWindowName;
  readonly percent: number;
  readonly resetsAt: string | null;
  readonly measuredAt: string;
}

/*
 * How many tokens one percent of an account's weekly window holds, learned from its history:
 *  - state       calibrated once `reports` reaches `needed`, learning before; also learning when
 *                `reports` has reached `needed` but the samples' windows hold no usage at all (a
 *                zero estimate would divide every row's tokens by nothing)
 *  - tokensPer1  the pooled ratio (the samples' tokens over their percents), null while learning
 *  - spread      the standard deviation of the samples' own ratios, null while learning
 *  - reports     how many weekly reports count as samples (5% or more, with a known reset)
 *  - needed      the samples it takes to calibrate
 */
export interface TokensPerPercent {
  readonly state: 'calibrated' | 'learning';
  readonly tokensPer1: number | null;
  readonly spread: number | null;
  readonly reports: number;
  readonly needed: 5;
}

/*
 * The CLI's `rate_limit_event` (the Agent SDK's SDKRateLimitInfo) arrives on every API request of a
 * subscription run, whatever the status. Its typed fields describe only the window that decided the
 * request; both windows come in `unifiedWindows`, a field the SDK's types do not declare (seen live:
 * `{five_hour: {utilization: 0, resetsAt: 1793534400, status: 'allowed'}, seven_day: {...}}`).
 * `utilization` there is a fraction of the window (the CLI shows it times 100) and `resetsAt` is in
 * Unix seconds. Read loosely: a window missing or malformed is null, and a report with neither
 * window is no report.
 */
const RawWindowSchema = v.object({
  utilization: v.pipe(v.number(), v.minValue(0)),
  resetsAt: v.optional(v.number()),
});

const RawReportSchema = v.object({
  unifiedWindows: v.object({
    five_hour: v.optional(v.unknown()),
    seven_day: v.optional(v.unknown()),
  }),
});

const windowOf = (raw: unknown): PlanWindow | null => {
  const parsed = v.safeParse(RawWindowSchema, raw);
  if (!parsed.success) return null;
  const { utilization, resetsAt } = parsed.output;
  return {
    percent: Math.min(100, Math.round(utilization * 100)),
    resetsAt: resetsAt === undefined ? null : new Date(resetsAt * 1000).toISOString(),
  };
};

/** The windows in one rate_limit_event's info, or null when it names neither. */
export const planLimitsOf = (info: unknown, measuredAt: Date): PlanLimits | null => {
  const report = v.safeParse(RawReportSchema, info);
  if (!report.success) return null;
  const fiveHour = windowOf(report.output.unifiedWindows.five_hour);
  const sevenDay = windowOf(report.output.unifiedWindows.seven_day);
  if (fiveHour === null && sevenDay === null) return null;
  return { fiveHour, sevenDay, measuredAt: measuredAt.toISOString() };
};

/** Whether two reports show the same figures, so an unchanged one is neither written nor pushed. */
export const sameWindows = (a: PlanLimits | null, b: PlanLimits): boolean => {
  const same = (x: PlanWindow | null, y: PlanWindow | null): boolean =>
    x === null || y === null ? x === y : x.percent === y.percent && x.resetsAt === y.resetsAt;
  return a !== null && same(a.fiveHour, b.fiveHour) && same(a.sevenDay, b.sevenDay);
};
