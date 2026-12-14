const BLOCKING_REQUEST_MAX_MILLISECONDS = 3000;
const QUIET_MILLISECONDS = 150;

interface NetworkWatch {
  readonly startedAt: Map<number, number>;
  lastActivityAt: number;
  nextRequestId: number;
}

type WatchedWindow = Window & typeof globalThis & { networkWatch?: NetworkWatch };

const beginRequest = (watch: NetworkWatch, view: Window): number => {
  const requestId = watch.nextRequestId;
  watch.nextRequestId += 1;
  watch.startedAt.set(requestId, view.performance.now());
  watch.lastActivityAt = view.performance.now();
  return requestId;
};

const endRequest = (watch: NetworkWatch, view: Window, requestId: number): void => {
  watch.startedAt.delete(requestId);
  watch.lastActivityAt = view.performance.now();
};

const watchFetch = (watch: NetworkWatch, view: WatchedWindow): void => {
  const originalFetch = view.fetch.bind(view);
  view.fetch = async (...fetchArguments: Parameters<typeof fetch>): Promise<Response> => {
    const requestId = beginRequest(watch, view);
    try {
      return await originalFetch(...fetchArguments);
    } finally {
      endRequest(watch, view, requestId);
    }
  };
};

const watchXmlHttpRequest = (watch: NetworkWatch, view: WatchedWindow): void => {
  const originalSend = view.XMLHttpRequest.prototype.send;
  view.XMLHttpRequest.prototype.send = function send(
    this: XMLHttpRequest,
    ...sendArguments: Parameters<XMLHttpRequest['send']>
  ): void {
    const requestId = beginRequest(watch, view);
    this.addEventListener('loadend', () => {
      endRequest(watch, view, requestId);
    });
    originalSend.apply(this, sendArguments);
  };
};

const watchOf = (view: WatchedWindow): NetworkWatch => {
  if (view.networkWatch !== undefined) return view.networkWatch;
  const watch: NetworkWatch = {
    startedAt: new Map(),
    lastActivityAt: view.performance.now(),
    nextRequestId: 0,
  };
  watchFetch(watch, view);
  watchXmlHttpRequest(watch, view);
  view.networkWatch = watch;
  return watch;
};

export const isNetworkQuiet = (view: Window): boolean => {
  const watch = watchOf(view as WatchedWindow);
  const now = view.performance.now();
  const blockingRequests = [...watch.startedAt.values()].filter(
    (startedAt) => now - startedAt < BLOCKING_REQUEST_MAX_MILLISECONDS,
  );
  return blockingRequests.length === 0 && now - watch.lastActivityAt >= QUIET_MILLISECONDS;
};
