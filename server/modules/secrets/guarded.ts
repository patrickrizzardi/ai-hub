import { BaseError, ForeignKeyConstraintError, UniqueConstraintError } from 'sequelize';
import { SecretsError } from './errors';

/*
 * The database errors of a secrets write, replaced before they leave the module (store.ts
 * re-exports both): Sequelize's errors carry the statement's parameters, which hold the ciphertext,
 * and the transport logs unexpected errors whole.
 */

const CONFLICTS: Readonly<Record<string, string>> = {
  serviceEnvEntries_project_envName_key: 'This project already has a variable with that name',
  secrets_user_kind_name_key: 'You already have a secret of this kind with that name',
  secrets_project_env_name_key: 'This project already has a secret with that variable name',
  secrets_project_name_key: 'This project already has a secret with that name',
  accounts_userId_name_key: 'You already have an account with that name',
};

export const constraintOf = (error: BaseError): string | undefined => {
  const constraint = (error as { parent?: { constraint?: unknown } }).parent?.constraint;
  return typeof constraint === 'string' ? constraint : undefined;
};

/*
 * The plain error that stands for a database error that is neither a conflict nor a missing owner:
 * it names the error class and the constraint, never the statement. Shared by every module that
 * guards its writes (secrets here, hostAccess/servers.ts).
 */
export const statementFreeError = (store: string, error: BaseError): Error => {
  const constraint = constraintOf(error);
  return new Error(
    `A write to ${store} failed (${error.name}${constraint === undefined ? '' : `, ${constraint}`})`,
  );
};

/*
 * Runs a write and replaces a database error with one that holds nothing of the statement: a
 * name already taken becomes the 'conflict' a user can act on, a project that is not the user's a
 * 'notFound', and anything else a plain error naming only the error class and the constraint.
 */
export const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    const constraint = constraintOf(error);
    if (error instanceof UniqueConstraintError) {
      throw new SecretsError(
        CONFLICTS[constraint ?? ''] ?? 'That name is already taken',
        'conflict',
      );
    }
    if (error instanceof ForeignKeyConstraintError && constraint === 'secrets_project_fkey') {
      throw new SecretsError('No such project', 'notFound');
    }
    throw statementFreeError('the secrets store', error);
  }
};
