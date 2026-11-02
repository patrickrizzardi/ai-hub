## Hub tool descriptions

A hub tool's description, and the `describe` text on each of its fields, is everything the agent
that calls it will ever know about it. It has no source code to read, so a limit that is only in
the code teaches the agent by refusal.

- Say what the tool does, what it changes, and what it returns, in the first sentences.
- Name every restriction the code enforces: who or what the caller may touch (its own items, the
  agents it leads, items the owner owns), required ids and where to find them (name the read tool
  that lists them), caps and size limits, and anything that needs the owner's approval before it
  takes effect. A refusal the agent can get should be predictable from the description.
- Say what the tool cannot do, and which tool does it instead (a tool that edits and cannot delete
  points at the delete tool).
- Say when the answer arrives. A call that returns at once while the owner decides later says so,
  and says how the decision reaches the agent.
- Each field says its allowed values or format, and what leaving it out, null and an empty list
  each do (keeps, clears, or replaces the whole list).
- A change to what a tool allows or refuses changes its description in the same commit. The
  description is documentation, so the doc auditor grades it against the code like any other.
- Write for the agent, in plain words, with no history of how the tool changed.
