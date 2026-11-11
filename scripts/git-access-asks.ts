import { parseArgs } from 'node:util';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../server/database/models';

/*
 * Counts, per ISO week, the asks to the owner for git access, so the agents' notes on git can be
 * judged by whether the count falls (card #234, plan #14). Read only; run it where the server runs
 * (it uses the database the server environment names: POSTGRES_HOST, POSTGRES_DB, ...):
 *
 *   bun scripts/git-access-asks.ts --from 2026-10-28 --to 2026-11-10
 *
 * --from and --to are UTC dates, both days included. Weeks are ISO weeks (Monday to Sunday, UTC); a
 * window that starts or ends mid-week counts only the days inside it, and the output says which.
 * Both are required: the baseline and the re-run must name their window, so nothing is a default.
 *
 * Two sources are read, both candidates first by window and kind, then by MATCH_RULES below:
 *   question  sessionQuestions: what an agent asked the owner with ask_user_question (its text and
 *             its options), dated by createdAt.
 *   blocked   taskEvents: an agent's move of a card to blocked, its reason (note), dated by the
 *             event's `at`, and only when the card was blocked on the owner. taskEvents does not
 *             keep blockedBy, so "on the owner" is read from what the board enforces: only the owner
 *             may move a card blocked on patrick out of blocked (ADDRESSED_TO_OWNER_SQL).
 *
 * The definition (windows, sources, the rules) is this file: change it and the baseline no longer
 * compares with the re-run. The rules are deliberately broad: they find every ask that could be one,
 * and a person tags each printed item "memory gap" (the agent should have known its git access) or
 * "permissions gap" (the access really was missing), and drops false positives, by hand.
 *
 * Time O(q + b) for the q questions and b blocked events of the window, memory the same: every
 * matched item is held to print it.
 */

interface MatchRule {
  name: string;
  pattern: RegExp;
}

// Each rule names one way an ask mentions git access. An item matches when any rule does, and the
// output lists which, so a rule that mostly finds false positives is visible and re-runs stay
// comparable. `accessNearGit` is a proximity rule: a bare "token" is an LLM
// token cost and a bare "access" is anything, so it needs a git word within 80 characters.
const GIT_WORDS = String.raw`(?:git|github|repos?|repository|repositories|push|merge|branch|worktree|pull request)`;
const ACCESS_WORDS = String.raw`(?:token|permission|permissions|access|credential|credentials|scope|approval|approve)`;
const MATCH_RULES: ReadonlyArray<MatchRule> = [
  { name: 'push', pattern: /\bpush(?:es|ed|ing)?\b/i },
  { name: 'merge', pattern: /\bmerge[sd]?\b|\bmerging\b/i },
  { name: 'worktree', pattern: /\bworktrees?\b/i },
  { name: 'branch', pattern: /\bbranch(?:es)?\b/i },
  { name: 'commit', pattern: /\bcommit(?:s|ted|ting)?\b/i },
  { name: 'git', pattern: /\bgit\b|\bgit_[a-z_]+\b/i },
  { name: 'github', pattern: /\bgithub\b/i },
  { name: 'repo', pattern: /\brepos?\b|\brepository\b|\brepositories\b/i },
  { name: 'pullRequest', pattern: /\bpull requests?\b|\bpr_[a-z_]+\b|\bPRs?\b/ },
  {
    name: 'accessNearGit',
    pattern: new RegExp(
      String.raw`\b${GIT_WORDS}\b.{0,80}\b${ACCESS_WORDS}\b|\b${ACCESS_WORDS}\b.{0,80}\b${GIT_WORDS}\b`,
      'is',
    ),
  },
];

// A card is "blocked on the owner" at an event when the card is still blocked on patrick and this
// is its latest event, or the card's next event is the owner moving it out of blocked. FALSE
// POSITIVE: the owner can also move a card blocked on its lead, and that reads as on the owner.
// FALSE NEGATIVE: a card blocked on patrick, then moved on by someone other than the owner
// (the hub, a lead's move after an escalation back) reads as not on the owner.
const BLOCKED_EVENTS_SQL = `
  SELECT e."id", e."taskId", e."at", e."note", t."title",
         CASE
           WHEN next."id" IS NULL AND t."status" = 'blocked' AND t."blockedBy" = 'patrick'
             THEN 'still blocked on patrick'
           WHEN next."fromStatus" = 'blocked' AND next."actorKind" = 'owner'
             THEN 'released by the owner'
         END AS "addressedToOwner"
  FROM "taskEvents" e
  JOIN "tasks" t ON t."id" = e."taskId" AND t."userId" = e."userId"
  LEFT JOIN LATERAL (
    SELECT n."id", n."fromStatus", n."actorKind"
    FROM "taskEvents" n
    WHERE n."taskId" = e."taskId" AND n."userId" = e."userId" AND n."id" > e."id"
    ORDER BY n."id"
    LIMIT 1
  ) next ON TRUE
  WHERE e."toStatus" = 'blocked'
    AND e."actorKind" = 'agent'
    AND e."at" >= $1::timestamptz AND e."at" < $2::timestamptz
  ORDER BY e."at", e."id"`;

const QUESTIONS_SQL = `
  SELECT q."id", q."sessionId", q."agentName", q."state", q."createdAt", q."text", q."options"
  FROM "sessionQuestions" q
  WHERE q."createdAt" >= $1::timestamptz AND q."createdAt" < $2::timestamptz
  ORDER BY q."createdAt", q."id"`;

interface QuestionRow {
  id: string;
  sessionId: string;
  agentName: string;
  state: string;
  createdAt: Date;
  text: string;
  options: Array<string>;
}

interface BlockedRow {
  id: number;
  taskId: number;
  at: Date;
  note: string | null;
  title: string;
  addressedToOwner: string | null;
}

type Source = 'question' | 'blocked';

interface Item {
  source: Source;
  id: string;
  at: Date;
  week: string;
  rules: Array<string>;
  context: string;
  excerpt: string;
}

const matchedRules = (text: string): Array<string> =>
  MATCH_RULES.filter((rule) => rule.pattern.test(text)).map((rule) => rule.name);

const DAY_MS = 86_400_000;

// ISO 8601 week of a UTC instant, "2026-W45": the week belongs to the year of its Thursday.
const isoWeekOf = (instant: Date): string => {
  const day = new Date(
    Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()),
  );
  const weekdayFromMonday = (day.getUTCDay() + 6) % 7;
  const thursday = new Date(day.getTime() + (3 - weekdayFromMonday) * DAY_MS);
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const firstThursdayWeekday = (firstThursday.getUTCDay() + 6) % 7;
  const week1Thursday = firstThursday.getTime() + (3 - firstThursdayWeekday) * DAY_MS;
  const week = 1 + Math.round((thursday.getTime() - week1Thursday) / (7 * DAY_MS));
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
};

const parseDay = (name: string, value: string | undefined): Date => {
  if (value === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`--${name} is required, as a UTC date YYYY-MM-DD`);
  }
  const day = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    throw new Error(`--${name} "${value}" is not a date`);
  }
  return day;
};

const EXCERPT_LENGTH = 160;

const excerptAround = (text: string, rules: Array<string>): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  const firstRule = MATCH_RULES.find((rule) => rules.includes(rule.name));
  const hit = firstRule === undefined ? null : firstRule.pattern.exec(flat);
  const start = hit === null ? 0 : Math.max(0, hit.index - 50);
  const slice = flat.slice(start, start + EXCERPT_LENGTH);
  return `${start > 0 ? '…' : ''}${slice}${start + EXCERPT_LENGTH < flat.length ? '…' : ''}`;
};

const weeksInWindow = (from: Date, lastDay: Date): Array<string> => {
  const weeks: Array<string> = [];
  for (let time = from.getTime(); time <= lastDay.getTime(); time += DAY_MS) {
    const week = isoWeekOf(new Date(time));
    if (!weeks.includes(week)) weeks.push(week);
  }
  return weeks;
};

const daysOfWeekInWindow = (week: string, from: Date, lastDay: Date): number => {
  let days = 0;
  for (let time = from.getTime(); time <= lastDay.getTime(); time += DAY_MS) {
    if (isoWeekOf(new Date(time)) === week) days += 1;
  }
  return days;
};

const { values } = parseArgs({
  options: { from: { type: 'string' }, to: { type: 'string' } },
});
const from = parseDay('from', values.from);
const lastDay = parseDay('to', values.to);
if (lastDay < from) throw new Error('--to is before --from');
const endExclusive = new Date(lastDay.getTime() + DAY_MS);

// SET TRANSACTION READ ONLY makes Postgres refuse any write in it, whatever this file's queries say.
const { questions, blockedEvents, databaseName } = await sequelize.transaction(
  async (transaction) => {
    await sequelize.query('SET TRANSACTION READ ONLY', { transaction });
    const bind = [from.toISOString(), endExclusive.toISOString()];
    const questionRows = await sequelize.query<QuestionRow>(QUESTIONS_SQL, {
      bind,
      transaction,
      type: QueryTypes.SELECT,
    });
    const blockedRows = await sequelize.query<BlockedRow>(BLOCKED_EVENTS_SQL, {
      bind,
      transaction,
      type: QueryTypes.SELECT,
    });
    const [current] = await sequelize.query<{ name: string }>('SELECT current_database() AS name', {
      transaction,
      type: QueryTypes.SELECT,
    });
    return {
      questions: questionRows,
      blockedEvents: blockedRows,
      databaseName: current?.name ?? 'unknown',
    };
  },
);

const items: Array<Item> = [];
for (const question of questions) {
  const text = [question.text, ...question.options].join(' | ');
  const rules = matchedRules(text);
  if (rules.length === 0) continue;
  items.push({
    source: 'question',
    id: question.id,
    at: question.createdAt,
    week: isoWeekOf(question.createdAt),
    rules,
    context: `${question.agentName}, ${question.state}`,
    excerpt: excerptAround(text, rules),
  });
}
for (const event of blockedEvents) {
  if (event.addressedToOwner === null || event.note === null) continue;
  const rules = matchedRules(event.note);
  if (rules.length === 0) continue;
  items.push({
    source: 'blocked',
    id: `card #${event.taskId} event ${event.id}`,
    at: event.at,
    week: isoWeekOf(event.at),
    rules,
    context: `${event.addressedToOwner}; "${event.title.slice(0, 60)}"`,
    excerpt: excerptAround(event.note, rules),
  });
}

console.log(`database ${databaseName}`);
console.log(
  `window ${from.toISOString().slice(0, 10)} to ${lastDay.toISOString().slice(0, 10)} (UTC, both included)`,
);
console.log(
  `read ${questions.length} questions and ${blockedEvents.length} agent blocked moves; ` +
    `${blockedEvents.filter((event) => event.addressedToOwner !== null).length} of the moves were on the owner`,
);
console.log(
  `rules ${MATCH_RULES.map((rule) => `${rule.name}=${rule.pattern.source}`).join('\n      ')}`,
);
console.log('\nmatched items (tag each: memory gap / permissions gap / false positive)');
for (const item of items) {
  console.log(
    `${item.at.toISOString()} ${item.week} ${item.source.padEnd(8)} ${item.id} [${item.rules.join(',')}] (${item.context})\n    ${item.excerpt}`,
  );
}
if (items.length === 0) console.log('(none)');

console.log('\nper ISO week (a week cut by the window counts only its days inside)');
console.log('week      days  questions  blocked  total');
for (const week of weeksInWindow(from, lastDay)) {
  const inWeek = items.filter((item) => item.week === week);
  const questionCount = inWeek.filter((item) => item.source === 'question').length;
  const blockedCount = inWeek.length - questionCount;
  console.log(
    `${week}  ${String(daysOfWeekInWindow(week, from, lastDay)).padStart(4)}  ${String(questionCount).padStart(9)}  ${String(blockedCount).padStart(7)}  ${String(inWeek.length).padStart(5)}`,
  );
}
console.log(`total ${items.length}`);
process.exit(0);
