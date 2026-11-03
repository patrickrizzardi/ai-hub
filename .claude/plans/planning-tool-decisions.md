# Planning and execution tools: decisions

Settled decisions for the hub's planning tool, execution tool and recon tool. Hub agents never see
the owner's Claude Code rules, so anything these tools rely on (spikes first, work then right then
fast, parking, blocker test) is carried by the tools themselves, in their questions, refusals and
descriptions.

## Evidence

Checked against the research findings (`research/2026-11-02-domain-agent-planning-evidence.md` in
the owner's docs). The strongest findings shape the whole design: agents game their own checks;
reliability falls as steps add up and goals drift as context grows; outside verification beats
self-reflection, and a same-model reviewer shares the worker's blind spots; agents rarely ask
clarifying questions unprompted; after action reviews are the best-measured human practice.

## Shape

- **Stateful tools, not runbooks.** A tool asks questions in order and refuses the next one until
  the current one is answered: sequential thinking, one step at a time. Going back is allowed: an
  earlier answer can be revised, and the answers that depended on it reopen.
- **Branching.** Earlier answers (the level, the style, what is unknown) pick the later questions.
- **Sequences are data.** A style is a set of question rows, not code, so a new style is rows.
- **Every answer is a concrete output**: a file list, a dependency, a named risk, a measure. A lazy
  answer is visible and can be refused.
- **Code checks structure, order, references and quotes. Reviewers grade content.** No tool claims
  to judge an architecture.
- **Resumable.** A guided session's state lives in the database, so a plan can span sessions.
- **Timed.** Every step is time-stamped, so a slow plan shows where the time went.
- **Swift is the top priority.** Sequence length scales by level (tactical about five questions,
  operational about twelve, strategic waits on the owner). Anything that is not a foundational
  blocker is parked during planning itself.

## Levels

- **Strategic**: intent, end state, measures, lines of effort. Intent, constraints and success
  measures come from the owner.
- **Operational**: execution and support for one deliverable.
- **Tactical**: tasks and their checklists. Folds into the execution tool.
- **Plans nest.** Each plan has a level and a parent. A child carries its parent's and
  grandparent's intent word for word, never a paraphrase, so drift down the chain is visible.
- **Child plans are written just in time**, each only after the deliverable before it lands.
- **A routing sequence runs first** and picks the level and style: how many teams, how reversible,
  how much is unknown. Most work lands at operational or tactical.

## Styles (proposed; each designed in depth when it is built)

- **Strategic**: design thinking; scenario planning or pre-mortem for hard-to-undo bets; OKRs as the
  goal format.
- **Operational**: MDMP; Shape Up shaping (fixed appetite, scope cut to fit); Wardley mapping.
- **Research and experiments**: hypothesis, variables, measurement, kill criteria.
- **Marketing**: campaign brief (audience, message, channel, measures).
- **Tactical, inside execution**: troop leading procedures, sprints, spikes.
- **Precision**: its own style on a single plan, checked against reference data with tolerance
  bands. Not a global setting.
- **Guards are split**: engine-level guards apply to every plan; style-level guards to one style.

## The plan record

- **OPORD-shaped, filled in order.** Each question writes one paragraph (situation, mission and
  intent, execution, support, command and signal) as structured fields on the plan row, rendered as
  its markdown body. Paragraph three does not open until two is filled.
- **The first answer creates the plan row** if none exists; later answers fill it.
- **Intent the owner already gave skips approval** when the agent quotes it word for word and the
  tool finds the quote in the owner's messages. Intent the agent writes goes to the owner for
  approval. The record shows quoted or approved.
- **Overlap check before the row exists.** The tool lists the project's open plans; the agent
  declares none, supersedes part of one (the old plan links to the new one), or finishes the old one
  first. A declared overlap is confirmed by the leader.
- **Parked review before planning.** The ledger entries for the area are listed; each is marked
  fired, waiting or overtaken. Only fired entries come into scope.
- **Measures.** Every plan states measures of effectiveness (did we hit the goal) and of performance
  (did we do the work). The execution tool's after action review checks them.
- **The board is used by the tool, not by memory**: it fills the plan row and creates the cards and
  their dependencies.

## Spikes

- **Spikes come before the plan that depends on them.** The planning sequence asks what is unknown;
  each answer becomes a spike card with a time box, exit questions and a predicted answer written
  before it starts, and the plan depends on it. The plan cannot go active until its spikes report.
- **Someone other than the spiker checks the evidence** before the findings count.
- **Hard time box.** On expiry the work takes the fallback (fake it, author it, or park the question)
  and moves on.
- **Kept spike code is reused.** The spike card's findings carry the tested snippet with its file
  and commit, and the task that builds on it links the spike card.

## Courses of action

- **Strategic and operational only**, scaled by reversibility, size, coupling and uncertainty: a
  choice high on any of them needs at least two alternatives with tradeoffs; a low one needs one,
  plus a line on why.
- **Alternatives come from separate contexts** (separate dispatches, so one draft can't anchor the
  others), and the pick gets an outside check.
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
  checks all three before work starts.
- **Acceptance checks the worker can't touch.** The plan sets the checks that prove a card done
  (tests, commands, measures) before work starts; the hub runs them, and the worker has no write
  access to them. Passing its own tests is never the worker's proof.
- **Small cards.** Reliability falls as steps add up, so a card is sized to stay short.
- **The first-line leader is involved only** on triggers declared in advance: a scope question, a
  deadlock between agents, finished work. Finished work is checked independently (the hub-run
  checks, then a reviewer that isn't the worker), never on the worker's word; anything missing
  goes back to whoever owns it.
- **Stop and flag.** A worker can stop and flag a problem (blocked with a reason) instead of
  pushing through, and stop rules are set by the plan, not the worker.
- **Consult lines** can act on what comes up in discussion only inside the exact scope the plan or
  task allows.
- **Replanning runs on outside signals** (a failed check, a spike that changed an assumption, a
  dependency that moved), using the steps of the Army's rapid in-execution decision process.
- **After action review closes every plan**: what was planned, what happened, why they differ,
  what to keep and what to change, read against the run's records. Lessons feed the parked ledger
  and the next plan.
- **Budgets.** Each plan carries a time and cost budget; going over is a declared trigger.
- **Military execution is the inspiration**, adapted per style.

## Recon

- **Its own reusable tool**, on the same engine, usable with or without a plan.

## First slice (after the research)

1. **Grid**: one page, one line per level and style naming what is distinctive, to prove the
   foundation holds all of them.
2. **Foundation**: plan rows gain level, parent, supersedes link, style and structured paragraphs,
   plus a table for each guided session's state.
3. **Spike**: the routing sequence and the operational OPORD sequence with its spike step, run on
   one real ai-hub job against today's planning, measuring time and plan quality.
4. **Then**: backbrief at accept, the other styles as rows, the execution tool, recon.
