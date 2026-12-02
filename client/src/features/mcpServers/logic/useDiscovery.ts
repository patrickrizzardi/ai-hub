import { useEffect, useRef, useState } from 'react';

import { mcpUrlProblem } from '@shared/validation/McpServer';

import { footMessage } from '../../secrets/components/dialogParts';
import { useDiscoverOauth } from '../api/queries';
import type { McpOAuthDiscovered } from '@shared/validation/McpServer';

/** A lookup that takes under this long shows nothing but the box that was there. */
const SLOW_LOOKUP_MS = 1_000;

export type DiscoveryView =
  /** No lookup has finished yet, and none is worth showing. */
  | { readonly phase: 'none' }
  | { readonly phase: 'looking' }
  | {
      readonly phase: 'found';
      readonly host: string;
      readonly found: Extract<McpOAuthDiscovered, { found: true }>;
    }
  | { readonly phase: 'notFound'; readonly host: string }
  /** The hub could not be asked, so nothing is known about the server's sign-in. */
  | { readonly phase: 'failed'; readonly host: string; readonly message: string };

interface Outcome {
  readonly host: string;
  readonly answer: McpOAuthDiscovered | null;
  readonly message: string;
}

/** The hub's words as one sentence: a refusal's text may or may not end in a stop. */
const sentenceOf = (text: string): string => (text.endsWith('.') ? text : `${text}.`);

const hostOf = (url: string): string => URL.parse(url)?.host ?? url;

/**
 * Asks the hub what sign-in the server at the Address offers: when the Address field loses focus
 * (`lookUp`), and once when the OAuth choice is first on. The box keeps its last answer while a
 * newer lookup runs, and says "Looking…" only once it has taken a second. A lookup for an address
 * that is not a valid https address is not sent.
 */
export const useDiscovery = ({
  url,
  active,
}: {
  readonly url: string;
  /** Whether the OAuth choice is on: nothing is asked while it is not. */
  readonly active: boolean;
}): { readonly view: DiscoveryView; readonly lookUp: () => void } => {
  const discover = useDiscoverOauth();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [slow, setSlow] = useState(false);
  const asked = useRef<string | null>(null);
  const lookUp = (): void => {
    const address = url.trim();
    if (!active || address === asked.current || mcpUrlProblem(address) !== null) {
      return;
    }
    asked.current = address;
    discover.mutate(address, {
      onSuccess: (answer) => {
        if (asked.current === address) {
          setOutcome({ host: hostOf(address), answer, message: '' });
        }
      },
      onError: (error) => {
        if (asked.current === address) {
          setOutcome({
            host: hostOf(address),
            answer: null,
            message: sentenceOf(footMessage(error) ?? 'The lookup failed'),
          });
        }
      },
    });
  };
  // once, when the choice is first on (a saved server opening on OAuth, or the owner picking it)
  useEffect(lookUp, [active]);
  useEffect(() => {
    if (!discover.isPending) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_LOOKUP_MS);
    return (): void => clearTimeout(timer);
  }, [discover.isPending]);
  if (!active) {
    return { view: { phase: 'none' }, lookUp };
  }
  if (discover.isPending && slow) {
    return { view: { phase: 'looking' }, lookUp };
  }
  if (outcome === null) {
    return { view: { phase: 'none' }, lookUp };
  }
  if (outcome.answer === null) {
    return { view: { phase: 'failed', host: outcome.host, message: outcome.message }, lookUp };
  }
  return {
    view: outcome.answer.found
      ? { phase: 'found', host: outcome.host, found: outcome.answer }
      : { phase: 'notFound', host: outcome.host },
    lookUp,
  };
};
