import type { ReactElement } from 'react';
import { Link } from 'react-router';

/**
 * The way to the Library's agents, for an empty state that says to attach one: an agent is
 * attached to a project on its own Projects tab there.
 */
export const AgentsInLibraryLink = (): ReactElement => (
  <Link
    to="/library?section=agents"
    className="text-ui whitespace-nowrap text-acc hover:text-acc-2"
  >
    Attach agents in the Library →
  </Link>
);
