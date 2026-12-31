export const settleHubWork = async (): Promise<void> => {
  const { stopTurnsInFlight } = await import('../modules/sessions/turns');
  const { runClosesInFlight } = await import('../modules/sessions/runLog');
  const { deliveriesInFlight } = await import('../modules/sessions/sessionOrder');
  const { boardWakesInFlight } = await import('../modules/sessions/boardWake');
  const { flushCountPushes } = await import('../modules/sessions/pauseAll');
  const { observerLooksInFlight } = await import('../modules/observers/trigger');
  for (;;) {
    const inFlight = [
      ...stopTurnsInFlight(),
      ...runClosesInFlight(),
      ...deliveriesInFlight(),
      ...observerLooksInFlight(),
      ...boardWakesInFlight(),
      ...flushCountPushes(),
    ];
    if (inFlight.length === 0) return;
    await Promise.allSettled(inFlight);
  }
};
