import { randomBytes } from 'node:crypto';
import { sequelize } from '../../database/models';
import Secret from '../../database/models/Secret';
import { WEBHOOK_SECRET_NAME } from '../../../shared/validation/Secret';
import { activeKeyring, open } from './crypto';
import { SecretsError } from './errors';
import { recordEvents } from './events';
import { eventOf, guarded, insertSecret, plainRow } from './store';

const WEBHOOK_SECRET_BYTES = 32;

export const readWebhookSecret = async (userId: number): Promise<string | null> => {
  const secret = await Secret.findOne({ where: { userId, kind: 'webhook' } });
  if (secret === null) return null;
  return open(activeKeyring(), secret, { userId: secret.userId, kind: secret.kind, id: secret.id });
};

export const ensureWebhookSecret = async (userId: number): Promise<string> => {
  const existing = await readWebhookSecret(userId);
  if (existing !== null) return existing;
  const value = randomBytes(WEBHOOK_SECRET_BYTES).toString('hex');
  try {
    await guarded(async () =>
      sequelize.transaction(async (transaction) => {
        const created = await insertSecret(transaction, {
          userId,
          kind: 'webhook',
          name: WEBHOOK_SECRET_NAME,
          value,
        });
        await recordEvents(transaction, userId, [eventOf(plainRow(created), 'created')]);
      }),
    );
    return value;
  } catch (error) {
    if (!(error instanceof SecretsError && error.kind === 'conflict')) throw error;
    const raced = await readWebhookSecret(userId);
    if (raced === null) throw error;
    return raced;
  }
};
