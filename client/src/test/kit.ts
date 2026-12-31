export const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

export const later = (stamp: string): string => new Date(Date.parse(stamp) + 1_000).toISOString();

export const minutesAgo = (minutes: number, now = Date.now()): string =>
  new Date(now - minutes * 60_000).toISOString();
