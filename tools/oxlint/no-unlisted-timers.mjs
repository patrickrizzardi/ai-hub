import path from 'node:path';

const SERVER_FOLDER = 'server';
const SERVER_TEST_HELPER_FOLDER = 'test';

const MESSAGE_ENDING =
  ' Fix the root cause: run the work on the event that changes the state, triggered by the code that makes the change, not on a clock that waits for something to notice. A timer is allowed only for an outside system that offers no event, behaviour that is about time (timeouts, idle detection, expiry, retention and cleanup, retry backoff, user-scheduled jobs), or a reconciliation sweep beside an event handler. If the timer is truly one of these, stop and say so in your report: only Chief can accept a new baseline entry. These do not count as a fix: switching this rule off, adding a new entry to oxlint-suppressions.json, or an inline disable directive.';
const INTERVAL_MESSAGE = `setInterval in server code is a polling loop.${MESSAGE_ENDING}`;
const REARMING_TIMEOUT_MESSAGE = `This setTimeout re-arms the function that runs it, which is a polling loop.${MESSAGE_ENDING}`;

const isServerFile = (filename, workingDirectory) => {
  const relativePath = path.relative(workingDirectory, filename);
  const [topFolder, secondFolder] = relativePath.split(path.sep);
  return topFolder === SERVER_FOLDER && secondFolder !== SERVER_TEST_HELPER_FOLDER;
};

const timerNameOf = (callee) => {
  if (callee.type === 'Identifier') return callee.name;
  const isNamedMember =
    callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier';
  return isNamedMember ? callee.property.name : null;
};

const keyName = (keyNode) => (keyNode?.type === 'Identifier' ? keyNode.name : null);

const functionNameOf = (functionNode) => {
  if (functionNode.id?.type === 'Identifier') return functionNode.id.name;
  const { parent } = functionNode;
  if (parent === undefined || parent === null) return null;
  if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier')
    return parent.id.name;
  if (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type)) {
    return keyName(parent.key);
  }
  if (parent.type === 'AssignmentExpression') {
    return parent.left.type === 'MemberExpression'
      ? keyName(parent.left.property)
      : keyName(parent.left);
  }
  return null;
};

const NON_CHILD_KEYS = ['parent', 'loc', 'range'];

const collectReferencedNames = (node, names) => {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) collectReferencedNames(child, names);
    return;
  }
  if (typeof node.type !== 'string') return;
  if (node.type === 'Identifier') names.add(node.name);
  for (const [key, child] of Object.entries(node)) {
    if (!NON_CHILD_KEYS.includes(key)) collectReferencedNames(child, names);
  }
};

const isFunctionNode = (node) =>
  ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type);

const addReferencesToFunction = (referencesByFunctionName, functionName, names) => {
  const known = referencesByFunctionName.get(functionName) ?? new Set();
  for (const name of names) known.add(name);
  referencesByFunctionName.set(functionName, known);
};

const mapReferencesByFunctionName = (node, referencesByFunctionName) => {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) mapReferencesByFunctionName(child, referencesByFunctionName);
    return;
  }
  if (typeof node.type !== 'string') return;
  if (isFunctionNode(node)) {
    const functionName = functionNameOf(node);
    if (functionName !== null) {
      const names = new Set();
      collectReferencedNames(node.body, names);
      addReferencesToFunction(referencesByFunctionName, functionName, names);
    }
  }
  for (const [key, child] of Object.entries(node)) {
    if (!NON_CHILD_KEYS.includes(key)) mapReferencesByFunctionName(child, referencesByFunctionName);
  }
};

const reachesAnyOf = (startNames, targetNames, referencesByFunctionName) => {
  const visited = new Set();
  const pending = [...startNames];
  while (pending.length > 0) {
    const name = pending.pop();
    if (targetNames.has(name)) return true;
    if (visited.has(name)) continue;
    visited.add(name);
    pending.push(...(referencesByFunctionName.get(name) ?? []));
  }
  return false;
};

export default {
  meta: { name: 'events' },
  rules: {
    'no-unlisted-timers': {
      meta: { type: 'problem' },
      create(context) {
        if (!isServerFile(context.filename, context.cwd)) return {};
        const referencesByFunctionName = new Map();
        const enclosingFunctionNames = [];
        const enterFunction = (functionNode) => {
          enclosingFunctionNames.push(functionNameOf(functionNode));
        };
        const exitFunction = () => {
          enclosingFunctionNames.pop();
        };
        return {
          Program(program) {
            mapReferencesByFunctionName(program, referencesByFunctionName);
          },
          FunctionDeclaration: enterFunction,
          'FunctionDeclaration:exit': exitFunction,
          FunctionExpression: enterFunction,
          'FunctionExpression:exit': exitFunction,
          ArrowFunctionExpression: enterFunction,
          'ArrowFunctionExpression:exit': exitFunction,
          CallExpression(node) {
            const timerName = timerNameOf(node.callee);
            if (timerName === 'setInterval') {
              context.report({ node, message: INTERVAL_MESSAGE });
              return;
            }
            if (timerName !== 'setTimeout' || node.arguments.length === 0) return;
            const namesInCallback = new Set();
            collectReferencedNames(node.arguments[0], namesInCallback);
            const enclosingNames = new Set(enclosingFunctionNames.filter((name) => name !== null));
            if (reachesAnyOf(namesInCallback, enclosingNames, referencesByFunctionName)) {
              context.report({ node, message: REARMING_TIMEOUT_MESSAGE });
            }
          },
        };
      },
    },
  },
};
