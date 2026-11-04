# Planning and execution tools: decisions

Settled decisions for the hub's planning tool, execution tool and recon tool. Hub agents never see
the owner's Claude Code rules, so anything these tools rely on (spikes first, work then right then
fast, parking, blocker test) is carried by the tools themselves, in their questions, refusals and
descriptions.

## Evidence

Checked against the research findings (`research/2026-11-02-domain-agent-planning-evidence.md` in
the owner's docs) and the researcher's review of this doc against them (2026-11-03). The strongest
findings shape the whole design: agents game their own checks, and checks they can't touch can
still be weak; reliability falls as steps add up and goals drift as context grows; outside
verification beats self-reflection, and a same-model reviewer shares the worker's blind spots;
agents rarely ask clarifying questions unprompted; after action reviews are the best-measured human
practice; gates on everything mostly pass and invite rubber-stamping. Strategic style choices
(design thinking, scenario planning, OKRs, Wardley mapping) have no evidence behind them and stay
proposals until built.

## Shape

- **Stateful tools, not runbooks.** A tool asks questions in order and refuses the next one until
  the current one is answered or deferred: sequential thinking, one step at a time.
- **Going back is allowed.** An earlier answer can be revised, and the answers that depended on it
  reopen.
- **Deferring is allowed.** A question that can't be answered yet is marked open and the sequence
  moves on. The plan can't go active while a question it needs is still open.
- **Branching.** Earlier answers (the level, the style, what is unknown) pick the later questions.
- **Sequences are data.** A style is a set of question rows, not code, so a new style is rows.
- **Every answer is a concrete output**: a file list, a dependency, a named risk, a measure. A lazy
  answer is visible and can be refused.
- **Code checks structure, order, references and quotes. Reviewers grade content.** No tool claims
  to judge an architecture.
- **Resumable.** A guided session's state lives in the database, so a plan can span sessions.
- **Logged as a reference class.** Every step is time-stamped, and every plan records its style,
  level, model and tools, its budget and its actual time and cost. Budgets are set from that history
  once 20 or more comparable runs exist; until then they are guesses and say so.
- **Swift is the top priority.** Sequence length scales by level (tactical about five questions,
  operational about twelve, strategic waits on the owner). Gates scale by risk: a check that would
  pass almost every time on low-risk work is logged, not gated. Anything that is not a foundational
  blocker is parked during planning itself.

## Levels

- **Strategic**: intent, end state, measures, lines of effort. Intent, constraints and success
  measures come from the owner.
- **Operational**: execution and support for one deliverable.
- **Tactical**: tasks and their checklists. Folds into the execution tool.
- **Plans nest.** Each plan has a level and a parent. A child carries its parent's and
  grandparent's intent word for word, never a paraphrase, and the leader compares each child plan's
  confirmation brief against that intent before it goes active.
- **Child plans are written just in time**, each only after the deliverable before it lands, and
  each starts from a fresh restatement of the intent and what the last deliverable taught.
  Drafting ahead is declined for now (it costs drafts that a changed assumption wastes, and early
  drafts anchor the commit); revisit once the reference class shows planning time is the
  bottleneck.
- **A routing sequence runs first** and picks the level and style: how many teams, how reversible,
  how much is unknown. Most work lands at operational or tactical.

## Styles (proposed; each designed in depth when it is built)

- **Strategic**: design thinking; scenario planning or pre-mortem for hard-to-undo bets; OKRs as the
  goal format. No evidence behind any of them beyond a pre-mortem lowering overconfidence.
- **Operational**: a rapid process by default (timely and effective over optimal; measured about
  20% faster). MDMP only for large or hard-to-undo work. Shape Up shaping (fixed appetite, scope cut
  to fit, never the acceptance checks). Wardley mapping.
- **Research and experiments**: hypothesis, variables, measurement, kill criteria.
- **Simulation**: objective validation against reference data, never judgement alone.
- **Marketing**: campaign brief (audience, message, channel, measures).
- **Tactical, inside execution**: troop leading procedures, sprints, spikes.
- **Precision**: its own style on a single plan, checked against reference data with tolerance
  bands. Not a global setting.
- **Guards are split**: engine-level guards apply to every plan; style-level guards to one style.

## Level and style grid (draft for the owner to strike lines from)

One line per style: when it runs, what is distinctive about it, and what it writes. Its only job is
to prove the foundation can hold every style before any style is built.

| Level       | Style                    | Runs when                                  | Distinctive steps                                                                              | Writes                                                                          |
| ----------- | ------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Any         | Routing                  | Every time, first                          | Teams involved, reversibility, unknowns, size                                                  | Level, style, rigor; may end at "no plan, just a card"                          |
| Strategic   | Design thinking          | The problem itself is unclear              | Who hurts and how, define the problem, ideas, scope of a first prototype                       | Situation, intent, end state, lines of effort                                   |
| Strategic   | Pre-mortem               | A hard-to-undo bet                         | Assume it failed, list why, guard each reason                                                  | Risks with guards, attached to the chosen plan                                  |
| Strategic   | OKR format               | Always at strategic, as the goal shape     | Objective plus measurable key results                                                          | Measures of effectiveness                                                       |
| Operational | Rapid (default)          | Most deliverables                          | Mission, one course of action (two if hard to undo), quick check, go                           | Execution, support, cards                                                       |
| Operational | MDMP                     | Large or hard-to-undo work                 | Mission analysis, two or more courses of action from separate contexts, compare, decide        | Execution, support, cards, the rejected options                                 |
| Operational | Shape Up                 | Fixed time, flexible scope                 | Appetite, rough solution, rabbit holes, what is out                                            | Appetite, cut list; acceptance checks never cut                                 |
| Operational | Wardley mapping          | Build versus buy, or where the value sits  | Users, needs, components by maturity                                                           | Component map, build/buy/reuse calls                                            |
| Operational | Research                 | A question to answer, not a thing to build | Hypothesis, variables, measurement, kill criteria                                              | Hypothesis, method, kill criteria, findings slot                                |
| Operational | Simulation               | A model whose output must match reality    | Research steps plus reference data and validation                                              | Reference data, validation method, tolerance                                    |
| Operational | Marketing brief          | A campaign                                 | Audience, message, channel, measures                                                           | Brief, measures                                                                 |
| Tactical    | Troop leading procedures | One card                                   | Receive, plan, backbrief, check, execute                                                       | The card's steps (the board's existing checklist), acceptance checks, backbrief |
| Tactical    | Sprint                   | A batch of cards in a time box             | Pick cards to fit the box, run, review                                                         | Card set, box end                                                               |
| Tactical    | Spike                    | An unknown blocks a card                   | Exit questions, predicted answer, time box, fallback                                           | Findings, snippet reference, outside check                                      |
| Any         | Recon                    | Before planning, or alone                  | Terrain, constraints, hazards, prior art                                                       | Recon report attached to the plan or card                                       |
| Any         | After action review      | A plan closes                              | Supposed to happen and what happened from records, causes quoted from the run, sustain, change | Up to three lessons (or zero with a reason), pending leader approval            |

**What the grid says the foundation must hold**

- **Rigor is a modifier, not a style.** Precision applies to research, simulation or any build
  (orbital mechanics in a game that only needs erosion to look right), so it is a column on the
  plan (`standard` or `precision`), not a row in the grid.
- **Common plan fields**: level, style, rigor, parent, supersedes link, status, OPORD paragraphs,
  intent with its source (quoted with the message it came from, or approved), measures, budget and
  actuals.
- **Style fields** vary (appetite and cut list, hypothesis and kill criteria, reference data and
  tolerance, component map), so they live in one structured field validated by a schema per style,
  not a column each.
- **Cards gain**: a spike kind (exit questions, predicted answer, time box, fallback, findings,
  snippet reference), acceptance checks the worker can't edit, and the backbrief.
- **Guided session state**: plan, sequence, current step, and each answer with its time and
  whether it is deferred.
- **Sequences are rows**: style, order, OPORD paragraph, branch condition, required output shape.
- **Routing can end in no plan at all.** A small job becomes a card with a checklist and never
  touches the plan table.

## Routing questions

Each asks for a concrete output, and the tool checks something mechanical on every answer.

- **R1 Kind**: build, answer a question, simulate, or campaign. _Check:_ one of the four; it picks
  the style family.
- **R2 Objective**: "you can now ___" plus the exit test someone performs. _Check:_ both present;
  the exit test names an action.
- **R3 Intent**: the owner's words quoted, or a proposal. _Check:_ a quote is found in the owner's
  messages; a proposal goes for approval and the plan waits.
- **R4 Size**: the areas touched (paths or systems) and how many agents. _Check:_ a non-empty list;
  paths exist in the workspace.
- **R5 Hard to undo**: anything that changes or deletes existing data (a migration that rewrites,
  drops or retypes stored rows or columns, a backfill that rewrites values rows already hold,
  deletes), money, or a published external API; or "none". A schema change that only adds, filling a
  newly added column with its default or a computed value (part of the add), and any validation
  schema change are not hard to undo. _Check:_ a list or an explicit none.
- **R6 Unknowns**: questions the code and docs can't answer, each naming what was already searched
  (docs, existing code, prior plans and spikes, the parked ledger) and came up empty; or "none".
  Finding an existing answer is cheaper than a spike, so a question with nothing searched is
  refused, and "none" names what was searched too. _Check:_ each is a question and names its
  search; none carries its search.
- **Route**: one area, one agent, no unknowns, nothing hard to undo → just a card (troop leading
  procedures). Several areas or agents, or anything hard to undo → rapid operational. Large and
  hard to undo → MDMP. Unclear problem or several deliverables → strategic (waits on the owner).

## Rapid operational questions

- **O1 Overlap**: the tool shows similar open plans; each is answered none, supersede part, or
  finish it first. _Check:_ every flag answered; the leader confirms. The plan row is created here.
- **O2 Parked**: the tool lists ledger entries matching R4's areas; each is marked fired, waiting
  or overtaken. _Check:_ every entry marked; fired entries join the scope.
- **O3 Situation**: what exists today that the work touches (files, tables, endpoints). _Check:_
  every path exists.
- **O4 Mission**: who does what and why, and the end state; the parent's intent carried word for
  word. _Check:_ the parent's intent present and unedited.
- **O5 Measures**: at least one of effectiveness and one of performance. _Check:_ one of each.
- **O6 Foundation**: each seam proven by a named run, unproven (becomes a spike), or not applicable
  with a reason; plus one shared-state line. _Check:_ every seam has one of the three; the
  shared-state line is present.
- **O7 Spikes**: one per R6 unknown and per unproven seam: exit questions, predicted answer, time
  box, fallback. _Check:_ every unknown covered; spike cards created.
- **O8 Approach**: one approach; if R5 is not none, at least two with tradeoffs, the pick and why.
  _Check:_ the count matches R5.
- **O9 Cards**: each card has one owner, one outcome, the files or areas it touches, and the spikes
  it waits on. Cards run in parallel by default: a dependency is allowed only with its reason (it
  needs the other card's output, they touch the same files, or an interface the other card sets
  is not frozen yet), and every card with no dependency is queued at once. _Check:_ every card has
  an owner; every dependency names its reason; two cards touching the same files either depend on
  each other or get split; dependencies have no loops; every spike blocks at least one card; a card
  too big is refused with "split it".
- **O10 Acceptance checks**: the commands, tests or measures that prove each card done. _Check:_
  every card has at least one; a reviewer grades their strength later.
- **O11 Support**: budget, tools, environments (throwaway databases only), and what is out of scope
  (parked). _Check:_ budget present; every environment named is a throwaway.
- **O12 Command and signal**: leader triggers (defaults filled in), stop rules set by the leader,
  who reviews. _Check:_ stop rules come from the leader, not the worker: quoted from the leader's
  words, or proposed for the leader to confirm on a card (blocked on the planner's lead, or on the
  owner when no seat leads it), the session waiting for the answer.
- **Commit**: every question answered or deferred, nothing the plan needs still open. Cards land on
  the board with their dependencies, the independent ones queued together, and each card gets the
  steps work, right, and fast (only with a measured need).

## The plan record

- **OPORD-shaped, filled in order.** Each question writes one paragraph (situation, mission and
  intent, execution, support, command and signal) as structured fields on the plan row, rendered as
  its markdown body.
- **The first answer creates the plan row** if none exists; later answers fill it.
- **Intent the owner already gave skips approval** when the agent quotes it word for word and the
  tool finds the quote in the owner's messages. Intent the agent writes goes to the owner for
  approval. The record shows quoted or approved.
- **Overlap check before the row exists.** The tool flags the project's open plans that look
  similar to the new one (it does the flagging, not the agent), and the leader confirms each flag
  as none, supersede part of it (the old plan links to the new one), or finish the old one first.
- **Parked review before planning.** The ledger entries for the area are listed; each is marked
  fired, waiting or overtaken. Only fired entries come into scope.
- **Measures.** Every plan states measures of effectiveness (did we hit the goal) and of performance
  (did we do the work). The after action review checks them.
- **The board is used by the tool, not by memory**: it fills the plan row and creates the cards and
  their dependencies.

## Spikes

- **Spikes come before the work that depends on them.** The planning sequence asks what is unknown;
  each answer becomes a spike card with a time box, exit questions and a predicted answer written
  before it starts. Only the cards that stand on a spike depend on it; the rest of the plan goes
  ahead.
- **Someone other than the spiker checks the evidence** before the findings count.
- **Hard time box.** On expiry the work takes the fallback (fake it, author it, or park the question)
  and moves on.
- **Kept spike code is reused, and reviewed like new code.** The spike card's findings carry the
  tested snippet with its file and commit, and the task that builds on it links the spike card.

## Courses of action

- **Required only for a hard-to-undo choice at strategic or operational level**: at least two
  alternatives with tradeoffs. Everything else names one, plus a line on why.
- **At strategic level, alternatives come from separate dispatches** (so one draft can't anchor the
  others) and the pick gets an outside check. Lower down this is optional: forking costs 66 to 182%
  more and helped measurably in a minority of cases.
- **Tactical parallel attempts are allowed, not required**: where a deterministic check can pick
  the winner, the leader may run two cheap attempts at once.
- **Execution gets a nudge** at accept to think of a few ways before starting, with nothing written.

## Execution

- **Per task: make it work, make it right, make it fast.** Work reaches green against the contract.
  Right is cleanup for simplicity and repetition, by the same agent in the same task, before handoff.
  Fast happens only on a measured need; without one it is a parked entry with a measured trigger,
  and a parked performance entry never holds up a plan.
- **Up front regardless**: schema, data format, API and index shape, and obvious waste (N+1 queries,
  quadratic work over unbounded input, whole-table reads for a count).
- **Backbrief** reuses the existing delegate-line setting, in two parts at accept: the
  confirmation (the task and end state in the worker's own words) and the backbrief proper (how it
  will do the work), plus a required ambiguity list, since agents rarely ask unprompted. The leader
  is the dispatching agent when it leads the worker, else the worker's nearest lead, else the owner.
  The leader checks them before work starts when its delegate line has the back brief switch on, the
  card is high-risk or the ambiguity list is not empty; otherwise they are logged and work starts. No
  card is required: a switched-on line waits at accept for card work and at dispatch for card-less
  work, so a dispatch naming its card starts no back brief session. The wait is enforced, not
  requested: while it lasts the worker's session can only read and accept the card (a switched
  line's card dispatch starts it so), the session takes one card's wait at a time, and the worker
  cannot edit the card. The leader's move to
  inProgress approves and hands the card to the worker, whose tools run again; a move to cancelled
  cancels it; any other move rejects it back to queued with a reason, and the worker briefs again.
- **Acceptance checks the worker can't touch.** The plan sets the checks that prove a card done
  before work starts (O10: a command the hub runs, or a human look the owner approves), and a
  reviewer grades the checks themselves for strength. They are stored on the card, where only a lead
  of its assignee or the owner changes them, and the card's exit test is the hub's rendering of
  them, as is the project they run in. The hub runs the commands against a frozen copy of the
  project's tree, named when the move to done starts the run, in the agents' sandbox with no network
  and read-only, and a run uses only the checks and project it recorded then. Passing its own tests
  is never the worker's proof: any agent's move to done of a card with checks starts a run instead,
  and only the hub (or the owner) moves it to done. A check's output is the check's words, never the
  hub's, wherever it is shown. A per-check network opt-in waits for the first check that must fetch
  or install.
- **Proof of done is deterministic or human.** The hub-run checks are the proof; a reviewer from
  the same model family is advice, not proof. High-risk work also gets the owner's look: a card is
  high-risk when it carries out an item the plan named hard to undo (R5), and its lead may change
  that. A passing run on a high-risk card, or one with a human look, waits on the owner's approval.
- **Small cards.** Reliability falls as steps add up, so a card is sized to stay short.
- **The first-line leader is involved on triggers declared in advance**: a scope question, a
  deadlock between agents, finished work, the plan no longer fitting, a step or repetition limit
  hit, and a stop-or-continue call. Anything missing from finished work goes back to whoever owns
  it.
- **Stop and flag.** A worker can stop and flag a problem (blocked with a reason) instead of
  pushing through. Stop rules are set by the leader, never by the worker.
- **Concurrency is capped** by the seat's existing maxRunning limit, and the cap is measured
  against the reference class, not guessed at once.
- **Consult lines** can act on what comes up in discussion only inside the exact scope the plan or
  task allows. Additions a worker finds mid-task are parked, not built.
- **Replanning runs on outside signals** (a failed check, a spike that changed an assumption, a
  dependency that moved), starts from a fresh restatement of the intent and the current state, and
  uses the steps of the Army's rapid in-execution decision process.
- **After action review closes every plan**, run by a tool through the Army's four questions
  (evidence: `research/2026-11-03-academic-agent-aar-lessons.md`; reviews fail between the lesson
  and the change, and agents misjudge causes and copy wrong lessons forward):
  1. _What was supposed to happen_: filled by the tool from the plan's intent, measures and budget.
  2. _What happened_: filled by the tool from the run's records (actual time and cost, fix rounds,
     failed checks, blocked events, replans). The agent only annotates.
  3. _Why it differed_: for each gap, the contributing causes, each quoting the failing step from
     the run's records. The tool refuses a quote it can't find there.
  4. _Sustain and change_: what worked that isn't standard yet, and the lessons.
- **A lesson is a class, not an instance**: "parallel agents with no shared schema diverge and
  cost fix rounds", never "an agent forgot a type". Each lesson states the class, its cause, when it
  applies (the conditions, so it isn't applied where it doesn't fit), a link to the instance it
  came from (plan, card, run), a change target (a planning question, rule or runbook, agent
  definition, tool, or check) with a checkable end state, and optionally its cost. No change target
  means it isn't a lesson; a slip goes nowhere (an unfixed one becomes a card).
- **Three lessons by default**; extras are stored as parked. **Zero is allowed with a one-line
  reason**, and is expected on runs already checked by tests, which gain least from reviews.
- **Lessons live in the database**, so none is ever lost: one row per lesson, linked many-to-many
  to plans (one "from" plan, any number of "applied in" plans). Statuses: pending, approved, parked,
  applied, archived. The review writes lessons as pending; the leader approves or archives each (an
  archived lesson stays readable with its reason, so an approver can't quietly bury an
  inconvenient one). **A lesson counts only once its change is verified**: the target is changed,
  the end state is checked, and the lesson moves to applied. Only applied lessons are shown to
  planners.
- **Approved lessons waiting for their change land in the owner's inbox** as their own kind;
  dismissing one archives it for now. The lessons page (sort, act on, archive, send to an agent for
  analysis and a fix) is parked and reads the same rows.
- **Budgets.** Each plan carries a time and cost budget; going over is a declared trigger.
- **Military execution is the inspiration**, adapted per style.

## Recon

- **Its own reusable tool**, on the same engine, usable with or without a plan.

## Build status

The one list of what is built and what is left, in build order. Each line points at the section
above that specifies it.

**Built (on main, live hub migrated through 64)**

- Plan record: level, style, rigor, parent, supersedes, OPORD paragraphs, quoted or approved intent,
  measures, budget (migration 62). Lessons table, `record_lesson` and `review_lesson`, the owner's
  lessons REST and Inbox kind (62).
- Engine: sequences as data, guided sessions with defer and revisit, the `plan_*` tools (63).
  Routing R1 to R7 ends in a card, rapid operational, or a recorded MDMP or strategic route that
  falls back to rapid. Rapid O1 to O12 commits the plan row and its cards; dependents auto-queue
  when their dependencies land (64).
- Checks: quoted intent found in the owner's messages, the opening message of a running turn
  included; overlap flags confirmed by the leader; parked entries matched to the plan's areas; stop
  rules quoted from the leader or proposed and confirmed by the leader; a card filed for an idle lead
  resumes or starts that lead (one per card).
- Smoke: two decoy jobs that read big and aren't, routed right on the rerun
  (`git log --grep="decoy rerun"`).

**Next, in order**

1. Live proof of the idle-lead wake on a throwaway stack (the tests stub the run).
2. Execution, slice 1: backbrief at accept and acceptance checks the worker can't touch, run by
   the hub and gating done (Execution), built on the planning-tool branch (migrations 66 and 68).
3. Execution, slice 2: work, right, fast inside a task; leader triggers; stop and flag; budget
   overrun as a trigger; replanning on outside signals; spike time box, fallback, outside check on
   findings, and reused snippets linked (Execution, Spikes).
4. After action review tool: the four questions from records, quoted causes, zero to three lessons
   (Execution).
5. Recon tool (Recon).
6. Other styles as rows: MDMP, troop leading procedures, sprint, Shape Up, research, simulation,
   marketing; strategic styles stay proposals until built (Styles, grid).
7. Budgets from the reference class once 20 comparable runs exist (Shape).

**Parked**: the lessons page and the plan page (`.claude/plans/parked.md`).
