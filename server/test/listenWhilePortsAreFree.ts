import type { YinzerFlow } from 'yinzerflow';

const LISTEN_ATTEMPTS = 5;
const LISTEN_RETRY_PAUSE_MS = 200;

export const listenWhilePortsAreFree = async (app: YinzerFlow): Promise<void> => {
  for (let attempt = 1; ; attempt++) {
    try {
      await app.listen();
      return;
    } catch (error) {
      const portsExhausted = Reflect.get(Object(error), 'code') === 'EADDRINUSE';
      if (!portsExhausted || attempt === LISTEN_ATTEMPTS) throw error;
      await Bun.sleep(LISTEN_RETRY_PAUSE_MS);
    }
  }
};
