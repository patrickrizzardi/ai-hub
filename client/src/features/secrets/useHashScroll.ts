import { useEffect } from 'react';
import { useLocation } from 'react-router';

/**
 * Scrolls to the element a link's `#hash` names, once it exists. A page that loads its data first
 * renders a spinner, so the target is not there when the address changes; `ready` says the page has
 * rendered what the hash can point at. Runs again when the hash changes, which a click on an
 * in-page anchor does (the router sees it as a navigation).
 */
export const useHashScroll = (ready: boolean): void => {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || hash === '') {
      return;
    }
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash, ready]);
};
