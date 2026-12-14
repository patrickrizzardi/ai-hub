import { readFileSync } from 'node:fs';

import { parseSync } from 'oxc-parser';

const ROUTE_FILES = ['client/src/app/router.tsx', 'client/src/features/auth/routes.tsx'];

const ROUTER_FACTORY = /^create[A-Za-z]*Router$/;
const REDIRECT_SOURCES = new Set(['react-router', 'react-router-dom']);
const TRANSPARENT_TYPES = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
]);
const FUNCTION_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'FunctionDeclaration',
]);
const MAX_CALL_DEPTH = 40;
const NOT_HAND_EDITABLE = 'Do not hand-edit feature-map.json.';

export const isRouteFile = (file) => ROUTE_FILES.includes(file);

const unwrap = (node) => (TRANSPARENT_TYPES.has(node.type) ? unwrap(node.expression) : node);

const readerError = (message) => new Error(`${message} ${NOT_HAND_EDITABLE}`);

const importedNameOf = (specifier) => {
  if (specifier.type === 'ImportDefaultSpecifier') return 'default';
  if (specifier.type === 'ImportNamespaceSpecifier') return '*';
  return specifier.imported.name ?? specifier.imported.value;
};

const indexDeclaration = (declaration, declarations) => {
  if (declaration.type === 'FunctionDeclaration' && declaration.id) {
    declarations.set(declaration.id.name, declaration);
  }
  if (declaration.type !== 'VariableDeclaration') return;
  for (const declarator of declaration.declarations) {
    if (declarator.id.type === 'Identifier' && declarator.init) {
      declarations.set(declarator.id.name, declarator.init);
    }
  }
};

const indexSource = (file) => {
  const source = readFileSync(file, 'utf8');
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) {
    throw readerError(`${file} cannot be parsed (${errors[0].message}). Fix the syntax error.`);
  }
  const imports = new Map();
  const declarations = new Map();
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      for (const specifier of statement.specifiers) {
        imports.set(specifier.local.name, {
          source: statement.source.value,
          imported: importedNameOf(specifier),
        });
      }
    } else {
      indexDeclaration(statement.declaration ?? statement, declarations);
    }
  }
  return { source, program, imports, declarations };
};

const makeReader = ({ resolveImport, joinRoutePath }) => {
  const indexes = new Map();
  const indexOf = (file) => {
    if (!indexes.has(file)) indexes.set(file, indexSource(file));
    return indexes.get(file);
  };
  return { resolveImport, joinRoutePath, indexOf };
};

const textOf = (node, file, reader) => {
  const text = reader.indexOf(file).source.slice(node.start, node.end).replace(/\s+/g, ' ');
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

const cannotRead = (node, scope, reader) =>
  readerError(
    `${scope.file} has \`${textOf(node, scope.file, reader)}\` where the feature map needs routes, and it cannot read that. Write route objects, array literals, conditionals over them, create*Router calls, or calls to functions declared in ROUTE_FILES (tools/feature-map-routes.mjs) that return them.`,
  );

const findDeclaration = (name, file, reader) => {
  const { imports, declarations } = reader.indexOf(file);
  if (declarations.has(name)) return { file, init: declarations.get(name) };
  const imported = imports.get(name);
  if (imported === undefined) return null;
  const importedFile = reader.resolveImport(imported.source, file);
  if (importedFile === undefined || !ROUTE_FILES.includes(importedFile)) return null;
  const init = reader.indexOf(importedFile).declarations.get(imported.imported);
  return init === undefined ? null : { file: importedFile, init };
};

const calleeNameOf = (callee) => {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed) return callee.property.name;
  return null;
};

const pathTextOf = (value, scope, reader) => {
  const node = unwrap(value);
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  throw readerError(
    `A route path in ${scope.file} is \`${textOf(node, scope.file, reader)}\`, not a string literal, so the feature map cannot tell which URL it serves. Write the path as a string literal.`,
  );
};

const routeOf = (object, scope, reader) => {
  const route = { file: scope.file, pathText: '', children: [] };
  for (const property of object.properties) {
    if (property.type !== 'Property' || property.computed)
      throw cannotRead(property, scope, reader);
    const key = property.key.name ?? property.key.value;
    if (key === 'path') route.pathText = pathTextOf(property.value, scope, reader);
    else if (['element', 'Component', 'lazy'].includes(key)) route[key] = property.value;
    else if (key === 'children') route.children = evalRoutes(property.value, scope, reader);
  }
  return route;
};

const returnedBy = (fn, scope, reader) => {
  if (fn.body.type !== 'BlockStatement') return fn.body;
  const [only, ...rest] = fn.body.body;
  if (only?.type !== 'ReturnStatement' || only.argument === null || rest.length > 0) {
    throw readerError(
      `${scope.file} has a route function whose body is not a single return statement (\`${textOf(fn, scope.file, reader)}\`), so the feature map cannot follow the routes it builds. Write the body as one return of the route tree.`,
    );
  }
  return only.argument;
};

const evalWrapperCall = (call, name, scope, reader) => {
  const found = findDeclaration(name, scope.file, reader);
  const fn = found === null ? null : unwrap(found.init);
  if (fn === null || !FUNCTION_TYPES.has(fn.type)) {
    throw readerError(
      `${scope.file} passes routes through \`${textOf(call, scope.file, reader)}\`, which is not a function declared in ROUTE_FILES, so the feature map cannot see what it does to their paths. Declare the function in a route file listed in ROUTE_FILES (tools/feature-map-routes.mjs), or write the routes inline.`,
    );
  }
  const key = `${found.file}#${name}`;
  const hasShapeProblem =
    fn.params.length !== call.arguments.length ||
    fn.params.some((param) => param.type !== 'Identifier');
  if (hasShapeProblem || scope.stack.includes(key) || scope.stack.length > MAX_CALL_DEPTH) {
    throw readerError(
      `${scope.file} calls \`${textOf(call, scope.file, reader)}\`, and the feature map can follow only a non-recursive route function with plain parameters, called with one route tree per parameter.`,
    );
  }
  const bindings = new Map(
    fn.params.map((param, position) => [
      param.name,
      evalRoutes(call.arguments[position], scope, reader),
    ]),
  );
  const inner = { file: found.file, bindings, stack: [...scope.stack, key] };
  return evalRoutes(returnedBy(fn, inner, reader), inner, reader);
};

const evalCall = (call, scope, reader) => {
  const callee = unwrap(call.callee);
  const name = calleeNameOf(callee);
  if (name !== null && ROUTER_FACTORY.test(name)) {
    if (call.arguments.length === 0) throw cannotRead(call, scope, reader);
    return evalRoutes(call.arguments[0], scope, reader);
  }
  if (callee.type !== 'Identifier') throw cannotRead(call, scope, reader);
  return evalWrapperCall(call, name, scope, reader);
};

const evalIdentifier = (identifier, scope, reader) => {
  if (scope.bindings.has(identifier.name)) return scope.bindings.get(identifier.name);
  const found = findDeclaration(identifier.name, scope.file, reader);
  const key = `${found?.file}#${identifier.name}`;
  if (found === null || scope.stack.includes(key)) throw cannotRead(identifier, scope, reader);
  const inner = { file: found.file, bindings: new Map(), stack: [...scope.stack, key] };
  return evalRoutes(found.init, inner, reader);
};

const evalRoutes = (node, scope, reader) => {
  const target = unwrap(node);
  switch (target.type) {
    case 'ArrayExpression':
      return target.elements
        .filter((element) => element !== null)
        .flatMap((element) =>
          evalRoutes(element.type === 'SpreadElement' ? element.argument : element, scope, reader),
        );
    case 'ObjectExpression':
      return [routeOf(target, scope, reader)];
    case 'ConditionalExpression':
      return [
        ...evalRoutes(target.consequent, scope, reader),
        ...evalRoutes(target.alternate, scope, reader),
      ];
    case 'LogicalExpression':
      if (target.operator !== '&&') throw cannotRead(target, scope, reader);
      return evalRoutes(target.right, scope, reader);
    case 'Identifier':
      return evalIdentifier(target, scope, reader);
    case 'CallExpression':
      return evalCall(target, scope, reader);
    default:
      throw cannotRead(target, scope, reader);
  }
};

const findRouterCalls = (node) => {
  if (node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(findRouterCalls);
  const nested = Object.values(node).flatMap(findRouterCalls);
  const isRouterCall =
    node.type === 'CallExpression' && ROUTER_FACTORY.test(calleeNameOf(unwrap(node.callee)) ?? '');
  return isRouterCall ? [node, ...nested] : nested;
};

const jsxNameOf = (node) => {
  const name = node.type === 'JSXElement' ? node.openingElement.name : null;
  return name?.type === 'JSXIdentifier' ? name.name : null;
};

const lazySpecifierOf = (node) => {
  const isArrow = node.type === 'ArrowFunctionExpression';
  const body = isArrow ? unwrap(node.body) : null;
  const isImport = body?.type === 'ImportExpression' && typeof body.source.value === 'string';
  return isImport ? body.source.value : null;
};

const showsOf = (route, fullPath, reader) => {
  const given = ['element', 'Component', 'lazy'].filter((form) => route[form] !== undefined);
  if (given.length === 0) return null;
  const where = `Route "${fullPath}" (${route.file})`;
  if (given.length > 1) {
    throw readerError(
      `${where} sets ${given.join(' and ')}, so the feature map cannot tell which one it shows. Give it exactly one of element: <Page />, Component: Page or lazy: () => import('<path to an existing file>').`,
    );
  }
  const [form] = given;
  const node = unwrap(route[form]);
  const specifier = form === 'lazy' ? lazySpecifierOf(node) : null;
  const name = form === 'element' ? jsxNameOf(node) : node.type === 'Identifier' ? node.name : null;
  if (specifier === null && name === null) {
    throw readerError(
      `${where} has ${form} \`${textOf(node, route.file, reader)}\`, which is not a single imported component, so its feature cannot be derived. Write element: <Page />, Component: Page or lazy: () => import('<path to an existing file>'), with Page imported from an existing file.`,
    );
  }
  return { specifier, name };
};

const importOf = (route, shows, reader) =>
  shows.name === null ? undefined : reader.indexOf(route.file).imports.get(shows.name);

const viewFileOf = (route, shows, reader) => {
  const specifier = shows.specifier ?? importOf(route, shows, reader)?.source;
  return specifier === undefined ? undefined : reader.resolveImport(specifier, route.file);
};

const isRedirect = (route, shows, reader) => {
  const imported = importOf(route, shows, reader);
  return (
    imported !== undefined &&
    REDIRECT_SOURCES.has(imported.source) &&
    imported.imported === 'Navigate'
  );
};

const leafOf = (route, fullPath, layoutFiles, reader) => {
  const shows = showsOf(route, fullPath, reader);
  if (shows === null) {
    throw readerError(
      `Route "${fullPath}" (${route.file}) has no element, Component, lazy or children and is not a redirect or a catch-all, so its feature cannot be derived and it would be left off the map. Give it exactly one of element: <Page />, Component: Page or lazy: () => import('<path to an existing file>').`,
    );
  }
  if (isRedirect(route, shows, reader)) return [];
  const viewFile = viewFileOf(route, shows, reader);
  if (viewFile === undefined) {
    throw readerError(
      `Route "${fullPath}" (${route.file}) shows ${shows.name ?? 'a lazy import'}, which is not imported from an existing project file, so its feature cannot be derived. Import the page from the file that holds it with a static import.`,
    );
  }
  return [{ fullPath, routeFile: route.file, viewFile, seeds: [viewFile, ...layoutFiles] }];
};

const collectLeaves = (route, parentPath, layoutFiles, reader) => {
  const fullPath = reader.joinRoutePath(parentPath, route.pathText);
  if (route.children.length === 0) {
    return route.pathText === '*' ? [] : leafOf(route, fullPath, layoutFiles, reader);
  }
  const shows = route.pathText === '*' ? null : showsOf(route, fullPath, reader);
  const layoutFile = shows === null ? undefined : viewFileOf(route, shows, reader);
  const inherited = layoutFile === undefined ? layoutFiles : [...layoutFiles, layoutFile];
  return route.children.flatMap((child) => collectLeaves(child, fullPath, inherited, reader));
};

export const readRoutes = async ({ fileSet, resolveImport, joinRoutePath }) => {
  const present = ROUTE_FILES.filter((file) => fileSet.has(file));
  if (present.length === 0) return { leaves: [], sharedFiles: [] };
  const missing = ROUTE_FILES.filter((file) => !fileSet.has(file));
  if (missing.length > 0) {
    throw readerError(
      `ROUTE_FILES lists ${missing.join(', ')}, which does not exist. Fix ROUTE_FILES in tools/feature-map-routes.mjs.`,
    );
  }
  const reader = makeReader({ resolveImport, joinRoutePath });
  const calls = present.flatMap((file) =>
    findRouterCalls(reader.indexOf(file).program).map((call) => ({ call, file })),
  );
  if (calls.length === 0) {
    throw readerError(
      `${present.join(', ')} holds no create*Router call, so there are no routes to read. Fix ROUTE_FILES in tools/feature-map-routes.mjs.`,
    );
  }
  const routes = calls.flatMap(({ call, file }) =>
    evalRoutes(call, { file, bindings: new Map(), stack: [] }, reader),
  );
  const leaves = routes.flatMap((route) => collectLeaves(route, '', [], reader));
  if (leaves.length === 0) {
    throw readerError(
      `${present.join(', ')} holds no route that shows a page. This generator reads React Router object routes only.`,
    );
  }
  return { leaves, sharedFiles: present };
};
