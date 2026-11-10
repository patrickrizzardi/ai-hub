// A planning call the hub refuses outright (a session or plan that is not the caller's, a line that
// cannot be planned now): the tool's error, where a refused answer comes back in the step instead.
export class PlanningError extends Error {
  override readonly name = 'PlanningError';
}
