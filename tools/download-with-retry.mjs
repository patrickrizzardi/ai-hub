import { errorText } from '../shared/utils/errorText';

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MILLISECONDS = 2000;

const sleepMilliseconds = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const isTransientStatus = (status) => status >= 500;

export const downloadWithRetry = async (
  url,
  {
    fetchUrl = fetch,
    sleep = sleepMilliseconds,
    maxAttempts = MAX_ATTEMPTS,
    baseDelayMilliseconds = BASE_DELAY_MILLISECONDS,
  } = {},
) => {
  let lastFailure = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) await sleep(baseDelayMilliseconds * 2 ** (attempt - 2));
    try {
      const response = await fetchUrl(url);
      if (response.ok) return { ok: true, bytes: Buffer.from(await response.arrayBuffer()) };
      if (!isTransientStatus(response.status)) {
        return {
          ok: false,
          message: `Cannot download ${url}: HTTP ${response.status}. This is not transient: the pinned release moved or the URL is wrong. Fix the pin in tools/check-infra.mjs; do not skip this check.`,
        };
      }
      lastFailure = `HTTP ${response.status}`;
    } catch (error) {
      lastFailure = `network error: ${errorText(error)}`;
    }
  }
  return {
    ok: false,
    message: `Cannot download ${url}: ${lastFailure}, still failing after ${maxAttempts} attempts. The host is down or unreachable: rerun the job later; do not skip this check.`,
  };
};
