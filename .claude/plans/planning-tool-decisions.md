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
  level, model and tools, and its actual time and cost.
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
- **A brainstorm runs first, then a routing sequence** that picks the level and style: how many
  teams, how reversible, how much is unknown. Most work lands at operational or tactical.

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
  intent with its source (quoted with the message it came from, or approved), measures and
  actuals.
- **Style fields** vary (appetite and cut list, hypothesis and kill criteria, reference data and
  tolerance, component map), so they live in one structured field validated by a schema per style,
  not a column each.
- **Cards gain**: a spike kind (exit questions, predicted answer, time box, fallback, findings,
  snippet reference).
- **Guided session state**: plan, sequence, current step, and each answer with its time and
  whether it is deferred.
- **Sequences are rows**: style, order, OPORD paragraph, branch condition, required output shape.
- **Routing can end in no plan at all.** A small job becomes a card with a checklist and never
  touches the plan table.

## Brainstorm and owner checkpoints

Agents rarely ask unprompted, so the tool asks for them (`git log --grep=collab-planning`).

- **Brainstorm**, before routing in every session but an experiment round: B1 end state, B2 why
  now, B3 how you'll know, B4 out of scope, B5 constraints, B6 pre-mortem, one at a time. Each is
  the owner's words (quoted as R3 quotes, or typed on a card) or the planner's opinion the owner
  asked for and accepted, stored as the planner's; the planner records its own challenge on each
  before moving on. The owner's question bank (five groups) is optional, answered by key at any
  point. Later questions show the answers they draw on, and the checks make the planner quote them:
  R3 and S1 refuse a proposal while B1 or B2 stands in the owner's typed words; O5 and S5 cite B3,
  O11 cites B4 and B5, S2 cites B5; an O9 card touching a path B4 names is refused.
- **Checkpoints**, each a wait on the owner: the intent read-back after O4, the unknowns and spikes at
  O7, the approach pick at O8, and the whole draft before any commit (O14, S8, E8). A note on the
  draft starting with a question's key reopens that question.
- **One seam asks the owner** (`server/modules/planning/owner.ts`), chat first and the card as the
  fallback (`git log --grep=planning-chat-first`): plan_answer files the card (the durable record),
  then asks the owner in the planner's own session through the question tool's machinery
  (`server/modules/sessions/planChat.ts`) and waits the tool's wait. An approval or the owner's words
  in chat are written onto the card as their decision, so everything after reads one shape; no page
  open, a session the owner does not talk to directly, a pick of "Answer later on the card", an
  expired wait or an ended run leave the card, and the session waits on it. An answer on the card
  while the chat waits answers the chat too.

## Routing questions

Each asks for a concrete output, and the tool checks something mechanical on every answer.

- **R1 Kind**: build, answer a question, simulate, campaign, or goal (a number to reach by a date).
  _Check:_ one of the five; it picks the style family.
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
  schema change are not hard to undo. _Check:_ a list or an explicit none. A list is risk approved
  once, at planning time: it goes to the owner on one card naming each item (the approval flow R3's
  proposal uses) and the plan waits; approved, it goes on, and a card that carries an item out names
  it (O9 `hardToUndo`) and needs no approval of its own; rejected, R5 reopens with the note.
- **R6 Unknowns**: questions the code and docs can't answer, each naming what was already searched
  (docs, existing code, prior plans and spikes, the parked ledger) and came up empty; or "none".
  Finding an existing answer is cheaper than a spike, so a question with nothing searched is
  refused, and "none" names what was searched too. _Check:_ each is a question and names its
  search; none carries its search.
- **Route**: a goal → the strategic sequence (below). One area, one agent, no unknowns, nothing
  hard to undo → just a card (troop leading procedures). Several areas or agents, or anything hard
  to undo → rapid operational. Large and hard to undo → MDMP. Unclear problem or several
  deliverables → the strategic styles not built yet (design thinking and the rest), recorded and
  offered rapid instead.

## Strategic questions

A goal with a number and a date becomes a parent plan with lines of effort and no cards. Intent,
constraints and success measures come from the owner. Engine guards apply to every plan; these are
the strategic style's.

- **S1 Intent and target**: the owner's mission quoted word for word (R3's check), or a proposal
  that waits on the owner's approval; the target number, what it counts, and its date. _Check:_ the
  quote is found; the date is after today.
- **S2 Constraints**, asked before the objective since they limit it: the spend cap (the owner's
  words quoted, or a proposal that waits on the owner's approval, as S1's; amount, currency and
  period, committed so far), channels, approval gates (one per scope: copy, creative, claims, legal,
  brand, spend, data, other; approver role, lead time, proof), pause authority, reallocation
  (`owner` by default, or `withinCap`), and one typed list of other limits. _Check:_ exactly one of
  quote or proposal, the quote found as S1's is; amount 0 is no paid spend and needs no currency or
  period, a cap above 0 names both; committed fits under it; channels and gate scopes named once.
- **S3 Evidence**: the owner's own data with a baseline (yes, partial, no; a reference with date,
  confidence and expiry), the fact sheet (a reference, or none and why), and a mark on every
  approved or applied lesson the hub shows. _Check:_ references dated, own data expiring after its
  date, every shown lesson marked.
- **S4 What drives the plan**: the biggest unknown (a question), the binding constraint
  (acquisition, activation, retention, monetisation, capacity, other), or both.
- **S5 Objective and measures**: learn the unknown or move the constraint, as S4 allows;
  guardrails; measures of effectiveness (baseline or "round 1 sets it", target value or range,
  date no later than S1's, source) and of performance.
- **S6 Positioning**: a statement and one message per segment, each message by copy id only and
  its proof traced to S3 or cited. Committing the plan approves no copy.
- **S7 Lines of effort**: parallel unless a line names the lines it comes after; each with its
  goal, child type, entry condition, exit criteria, stop rule (looping back to S1 to S6) and owner;
  plus what is not done yet and the review date. _Check:_ no loop, child types from the built
  styles only (the sequences that write an operational plan: experiment and rapid today, so a new
  style counts the day its sequence exists), owners the planner or agents it leads.
- **Commit**: the parent plan row (every OPORD paragraph, the measures, a style record holding
  every answer and one record per line), approved by the owner at S8. Each line's
  child is planned just in time: plan_start names the parent and the line, and is refused while the
  parent awaits an approval (only a plan held before the fold can), and unless the line is the caller's or an agent's it leads, every line it comes after has a done child, and the line
  has no other child open. The child carries the parent's and grandparent's intent word for word.
- **The spend cap is the owner's answer, per plan**: spend belongs to a product, not the org, so the
  cap is S2's answer, stored with the strategic plan it bounds, and nothing else stores one
  (`git log --grep=cap-into-plan`). The planner never sets it: the owner's words, or the owner's
  approval of a proposal. The engine refuses a round whose cost, with what the plan has committed,
  goes over it. Spend is not tracked yet (parked).

## The owner approves a plan once, at the draft review

- **The draft review is the approval.** The rapid operational, strategic and experiment commits run
  only after the owner approved the whole draft (O14, S8, E8), which is iterative: a note reopens a
  question instead of cancelling the plan. The commit writes the plan `approval` approved
  (`boardPlans.approval`; migration 94; `server/modules/board/planApproval.ts` approveAtReview) and
  files no "Approve plan" card, so nothing in the plan is held and the planning session is
  committed and waits on nothing (`git log --grep=owner-approves-once`).
- **The hold stays as enforcement.** While a plan, or any plan above it, is pending or rejected, no
  card of it moves into inProgress, needsReview, inReview or done, by anyone, the owner included;
  an agent cannot move a card off such a plan; and a strategic plan's lines take no child plan.
  Nothing writes pending any more, and nothing answers an "Approve plan" card (the answer path was
  deleted once no plan was pending: `git log --grep=planning-chat-first`).
- **An approved parent approves no child.** Each child plan is approved at its own draft review.
- **Only those three commits write approved.** A plan from before migration 94, the single-card
  route, and every plan or card made any other way carry no approval and are not held; each such
  path is in the parked ledger.

## Experiment questions

One round of a line whose child type is experiment, planned as a child plan with cards.

- **E1** what the round learns (from the parent's S4, which the hub shows), why the entry
  condition holds, and the carried intent. **E2** the cells: segment (from S6), message by copy id,
  channel (from S2); a fixed window; a minimum sample or "directional only". **E3** how the result
  is read, its baseline and tracking. **E4** the decision rule before the test: promote, iterate,
  stop, the round cap, the round's cost. **E5** approvals as schedule items, one card per approval,
  every cell covered by each copy and claims gate. **E6** the cards. **E7** the stop rule and the
  parent question it loops back to.
- **Engine refusals**: a cell card that does not wait on the setup card and its approvals; a
  readout missing a cell; a decision not after the readout; a cost that, with what the parent and
  its other children have committed, passes the parent's cap (exactly at it passes); a later round
  raising the cap its first round set. A round past the line's round cap goes to the owner and the
  session waits. The decision rule is answered before the cards exist and stored with the commit's
  time; changing the cells reopens it.
- **Outcomes** on the decision card: promote, iterate (a new round on the same line), stop, or
  revise-parent: `plan_revise_parent` reopens the parent's answer, keeps the old one in the
  record, raises the revision and the version, flags open child plans and their cards, and files a
  card for the owner. Re-answering it is the owner's for now (parked).

## Rapid operational questions

- **O1 Overlap**: the tool shows similar open plans; each is answered none, supersede part, or
  finish it first. _Check:_ every flag answered. The calls stand as the planner's and the plan records them; nobody
  confirms. The plan row is created here.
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
- **O7 Spikes**: one per R6 unknown and per unproven seam, or a cut with why: exit questions,
  predicted answer, time box, fallback; always asked, and the owner adds or cuts at its card.
  _Check:_ every unknown covered or cut; a spike the owner asked for quotes their note.
- **O8 Approach**: at least two approaches with tradeoffs and the planner's recommendation; the
  owner picks at its card. _Check:_ two or more, each with tradeoffs.
- **O9 Cards**: each card has one owner, one outcome, the files or areas it touches, and the spikes
  it waits on. Cards run in parallel by default: a dependency is allowed only with its reason (it
  needs the other card's output, they touch the same files, or an interface the other card sets
  is not frozen yet), and every card with no dependency is queued at once. _Check:_ every card has
  an owner; every dependency names its reason; two cards touching the same files either depend on
  each other or get split; dependencies have no loops; every spike blocks at least one card; a card
  too big is refused with "split it". A card for work that finished before the plan committed
  carries `ranBefore` (the sessions that did it, and a commit on the default branch); the commit
  writes its history from those sessions' run records (decided: a hub fix, Chief's call). _Check:_
  sessions are the owner's agent's, in the planner's dispatch tree, with runs and none open; the
  commit is on the default branch; it depends only on other `ranBefore` cards and waits on no spike.
- **O10 Done criteria**: the commands, tests or measures that prove each card done, as text that
  becomes the card's exit test; the hub runs none of them. _Check:_ every card has at least one; a
  reviewer grades their strength later; a `ranBefore` card also carries claims (the ones `move_task`
  takes on finishing), and no other card does.
- **O11 Support**: tools, environments (throwaway databases only), and what is out of scope
  (parked). _Check:_ every environment named is a throwaway.
- **O12 Verifiers**: for each card, the verifier lenses it needs, picked from the lenses of the
  verifier agents the plan or the org allows, which the hub shows with the question. _Check:_ every
  card listed once, every lens on offer; an empty list leaves the card to its leader. The commit
  writes each card's lenses and its O9 touches (its links).
- **O13 Documentation**: a plan that finishes leaves its docs true, decided once at plan close
  (the hub stores no phases, and docs edited mid-plan go stale). The planner names up to 6 docs the
  plan makes false or leaves missing: existing docs that describe files or behavior it changes, and
  a new doc only for a contract a user or an agent relies on; or none with a one-line reason. The
  hub shows the docs on the default branch that mention a path the O9 cards touch
  (`shared/planning/docs.ts`). _Check:_ docs with an owner the planner may use, each a `.md` path
  named once, a doc to update in the workspace and a new one not; or none with its reason. The
  commit makes one last card that depends on every O9 card, links the docs and the touched paths,
  carries the hub's done criteria (claims cite their code, nothing describes gone behavior, no
  other doc changed) and the docs lens when an allowed verifier carries it; none makes no card and
  the execution paragraph records the reason.
- **O14 Owner review**: the whole draft goes to the owner before any card exists. _Check:_ the
  commit's checks across answers pass first.
- **Commit**: every question answered or deferred, nothing the plan needs still open. Cards land on
  the board with their dependencies, the independent ones queued together, and each card gets the
  steps work, right, and fast (only with a measured need). The plan is then held for the owner's
  approval (see "The owner approves every committed plan").

## The plan record

- **OPORD-shaped, filled in order.** Each question writes one paragraph (situation, mission and
  intent, execution, support, command and signal) as structured fields on the plan row, rendered as
  its markdown body.
- **The first answer creates the plan row** if none exists; later answers fill it.
- **Intent the owner already gave skips approval** when the agent quotes it word for word and the
  tool finds the quote in the owner's messages. Intent the agent writes goes to the owner for
  approval. The record shows quoted or approved.
- **Overlap check before the row exists.** The tool flags the project's open plans that look
  similar to the new one (it does the flagging, not the agent), and the planner calls each flag as
  none, supersede part of it (the old plan links to the new one), or finish the old one first. The
  calls stand as the planner's and are logged in the plan; no leader confirms them.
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
  and moves on. Accepting a spike stores its deadline (tasks.timeBoxAt), and the hub wakes the
  accepting session with the fallback when it comes, unless the card has left inProgress.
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
- **No approvals during execution.** Risk is approved once, at planning time (R5), and the plan
  once, at its commit, before any card starts; nothing waits on the owner or a leader after that. There is no backbrief at accept: the delegate line's
  back brief switch works only as it did, at dispatch (a read-only brief session the dispatcher
  approves).
- **Done criteria are text.** O10 asks for each card's criteria as plain text, written to the card's
  exit test, which the card's leader and whoever fixes the card verify by reading and running them.
  The hub runs nothing and stores no checks; a reviewer grades the criteria for strength later.
  Passing its own tests is a worker's claim, not proof: the leader checks, or the card's verifiers
  do.
- **Verifiers check claims.** A worker finishes a card with claims (criterion and evidence). When the
  card has lenses (O12) and allowed verifier agents carry them, the finish lands in needsReview and
  the hub launches one fresh session per verifier, which sees only the title, exit test and claims,
  reads the project read-only and calls submit_verdict. All pass: done. Any fail: blocked on the
  leader with the findings. After three failed rounds the leader fixes it or escalates it up the
  chain, to the owner at the top (server/modules/board/verify.ts).
- **Small cards.** Reliability falls as steps add up, so a card is sized to stay short.
- **Stop and flag.** A worker can stop and flag a problem (blocked with a reason) instead of
  pushing through.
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
  1. _What was supposed to happen_: filled by the tool from the plan's intent and measures.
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
- **Military execution is the inspiration**, adapted per style.

## Recon

- **Its own reusable tool**, on the same engine, usable with or without a plan.

## Build status

The one list of what is built and what is left, in build order. Each line points at the section
above that specifies it.

**Built (on main, live hub migrated through 64)**

- Plan record: level, style, rigor, parent, supersedes, OPORD paragraphs, quoted or approved intent,
  measures (migration 62; its budget columns dropped in 71). Lessons table, `record_lesson` and `review_lesson`, the owner's
  lessons REST and Inbox kind (62).
- Engine: sequences as data, guided sessions with defer and revisit, the `plan_*` tools (63).
  Routing R1 to R7 ends in a card, rapid operational, or a recorded MDMP or strategic route that
  falls back to rapid. Rapid O1 to O13 commits the plan row and its cards; dependents auto-queue
  when their dependencies land (64).
- Checks: quoted intent found in the owner's messages, the opening message of a running turn
  included; overlap flags called by the planner and logged in the plan; parked entries matched to
  the plan's areas; hard-to-undo items approved once by the owner (R5).
- Smoke: two decoy jobs that read big and aren't, routed right on the rerun
  (`git log --grep="decoy rerun"`).

- Strategic (S1 to S7) and experiment (E1 to E7) sequences, the spend cap as each strategic plan's
  S2 answer, and `plan_revise_parent` (migration 91: planSessions parent line; migration 92 dropped
  91's org-wide spend cap).

**Next, in order**

1. Execution: work, right, fast inside a task; replanning on outside signals; spike time box,
   fallback, outside check on findings, and reused snippets linked (Execution, Spikes). Slice 1's
   hub-run acceptance checks, backbrief at accept, stop rules, leader triggers and budgets were cut
   (`git log --grep=execution-slice-1`).
2. After action review tool: the four questions from records, quoted causes, zero to three lessons
   (Execution).
3. Recon tool (Recon).
4. Other styles as rows: MDMP, troop leading procedures, sprint, Shape Up, research, simulation,
   marketing, program and campaign children; the other strategic styles stay proposals until built
   (Styles, grid).

**Parked**: the lessons page and the plan page (`.claude/plans/parked.md`).
