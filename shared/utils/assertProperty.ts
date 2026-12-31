import fc from 'fast-check';
import { errorText } from './errorText';

const ROOT_CAUSE_GUIDANCE = [
  'A property test found an input that breaks the rule it guards.',
  'Fix the root cause: make the code obey the rule for every input, using the counterexample above.',
  'These are not fixes: narrowing the generator, adding fc.pre, lowering numRuns or a fixed seed that avoids the input, loosening the assertion, or deleting the property.',
  'Replay with the seed and path printed above.',
].join('\n');

export const assertProperty = <Inputs>(property: fc.IProperty<Inputs>): void => {
  try {
    fc.assert(property);
  } catch (error) {
    const failure = errorText(error);
    throw new Error(`${failure}\n\n${ROOT_CAUSE_GUIDANCE}`, { cause: error });
  }
};
