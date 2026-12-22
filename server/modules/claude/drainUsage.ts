import { BaseError } from 'sequelize';
import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { RecordedUsage, UsageTracker } from './usage';

const DATABASE_RETRY_DELAYS_MS = [200, 400, 800];

const recordedAfterRetries = async (
  record: () => ReturnType<UsageTracker['record']>,
): Promise<RecordedUsage> => {
  for (const delayMs of DATABASE_RETRY_DELAYS_MS) {
    try {
      return await record();
    } catch (failure) {
      if (!(failure instanceof BaseError)) throw failure;
      await Bun.sleep(delayMs);
    }
  }
  return record();
};

export interface DrainUsage {
  spent: RecordedUsage;
  recorded: boolean;
}

export const recordDrainUsage = async (
  record: () => ReturnType<UsageTracker['record']>,
  result: SDKResultMessage,
  sessionId: string,
  totalMicrosBefore: number,
): Promise<DrainUsage> => {
  try {
    return { spent: await recordedAfterRetries(record), recorded: true };
  } catch (failure) {
    console.error(
      `Session ${sessionId}: usage of the late result ${result.uuid} was not recorded`,
      failure,
    );
    return {
      spent: {
        turnMicros: 0,
        totalMicros: totalMicrosBefore,
        turnTokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      recorded: false,
    };
  }
};
