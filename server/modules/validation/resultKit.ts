import * as v from 'valibot';
import { issueText } from './issueText';

interface ResultKitIssue {
  path: string;
  message: string;
}

export interface ResultKitError extends Error {
  readonly kind: string;
}

export type KitResult<TError extends ResultKitError, TValue> =
  { ok: true; value: TValue } | { ok: false; error: TError };

type ResultKitErrorClass<TError extends ResultKitError> = new (
  message: string,
  kind: 'invalid' | 'failed',
  extra: { issues?: ReadonlyArray<ResultKitIssue>; cause?: unknown },
) => TError;

export interface ResultKit<TError extends ResultKitError> {
  succeed: <TValue>(value: TValue) => KitResult<TError, TValue>;
  fail: <TValue>(error: TError) => KitResult<TError, TValue>;
  failed: (cause: unknown) => TError;
  invalidInput: (issues: ReadonlyArray<v.BaseIssue<unknown>>) => TError;
  parseInput: <TSchema extends v.GenericSchema>(
    schema: TSchema,
    input: unknown,
  ) => KitResult<TError, v.InferOutput<TSchema>>;
  attempt: <TValue>(work: () => Promise<TValue>) => Promise<KitResult<TError, TValue>>;
  unwrap: <TValue>(result: KitResult<TError, TValue>) => TValue;
}

export const resultKit = <TError extends ResultKitError>(
  ErrorClass: ResultKitErrorClass<TError>,
  failedMessage: string,
): ResultKit<TError> => {
  const succeed = <TValue>(value: TValue): KitResult<TError, TValue> => ({ ok: true, value });

  const fail = <TValue>(error: TError): KitResult<TError, TValue> => ({ ok: false, error });

  const failed = (cause: unknown): TError => new ErrorClass(failedMessage, 'failed', { cause });

  const invalidInput = (issues: ReadonlyArray<v.BaseIssue<unknown>>): TError =>
    new ErrorClass('Invalid input', 'invalid', {
      issues: issues.map((issue) => ({
        path: v.getDotPath(issue) ?? '',
        message: issueText(issue),
      })),
    });

  const parseInput = <TSchema extends v.GenericSchema>(
    schema: TSchema,
    input: unknown,
  ): KitResult<TError, v.InferOutput<TSchema>> => {
    const parsed = v.safeParse(schema, input);
    return parsed.success ? succeed(parsed.output) : fail(invalidInput(parsed.issues));
  };

  const attempt = async <TValue>(
    work: () => Promise<TValue>,
  ): Promise<KitResult<TError, TValue>> => {
    try {
      return succeed(await work());
    } catch (error) {
      if (error instanceof ErrorClass) return fail(error);
      return fail(failed(error));
    }
  };

  const unwrap = <TValue>(result: KitResult<TError, TValue>): TValue => {
    if (result.ok) return result.value;
    const { error } = result;
    throw error.kind === 'failed' && error.cause !== undefined ? error.cause : error;
  };

  return { succeed, fail, failed, invalidInput, parseInput, attempt, unwrap };
};
