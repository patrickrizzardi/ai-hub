export const settleHubWork = async (): Promise<void> => {
  const { stopTurnsInFlight } = await import('../modules/sessions/turns');
  const { runClosesInFlight } = await import('../modules/sessions/runLog');
  const { deliveriesInFlight } = await import('../modules/sessions/sessionOrder');
  for (;;) {
    const inFlight = [...stopTurnsInFlight(), ...runClosesInFlight(), ...deliveriesInFlight()];
    if (inFlight.length === 0) return;
    await Promise.allSettled(inFlight);
  }
};
