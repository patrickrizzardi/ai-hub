import { readFileSync } from 'node:fs';

import { parseSync } from 'oxc-parser';

const WHOLE_MODULE = '*';
const DEFAULT_EXPORT = 'default';
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"])([^'"]+)\1/g;

const identifiersIn = (text) => new Set(text.match(IDENTIFIER) ?? []);

const nameOf = (node) => node.name ?? node.value;

const boundNames = (pattern) => {
  if (pattern === null || pattern === undefined) return [];
  if (pattern.type === 'Identifier') return [pattern.name];
  if (pattern.type === 'ObjectPattern') {
    return pattern.properties.flatMap((property) =>
      boundNames(property.type === 'RestElement' ? property.argument : property.value),
    );
  }
  if (pattern.type === 'ArrayPattern') return pattern.elements.flatMap(boundNames);
  if (pattern.type === 'AssignmentPattern') return boundNames(pattern.left);
  if (pattern.type === 'RestElement') return boundNames(pattern.argument);
  return [];
};

const declaredNames = (declaration) => {
  if (declaration.type === 'VariableDeclaration') {
    return declaration.declarations.flatMap(({ id }) => boundNames(id));
  }
  return declaration.id ? [nameOf(declaration.id)] : [];
};

const createIndex = () => ({
  imports: new Map(),
  declarations: new Map(),
  exports: new Map(),
  starSources: [],
  eagerSources: [],
  eagerTokens: new Set(),
});

const addDeclaration = (index, name, tokens) => {
  const known = index.declarations.get(name) ?? new Set();
  for (const token of tokens) known.add(token);
  index.declarations.set(name, known);
};

const indexImport = (index, statement) => {
  const source = statement.source.value;
  if (statement.specifiers.length === 0) index.eagerSources.push(source);
  for (const specifier of statement.specifiers) {
    let imported = nameOf(specifier.imported ?? { name: DEFAULT_EXPORT });
    if (specifier.type === 'ImportDefaultSpecifier') imported = DEFAULT_EXPORT;
    if (specifier.type === 'ImportNamespaceSpecifier') imported = WHOLE_MODULE;
    index.imports.set(specifier.local.name, { source, imported });
  }
};

const indexExportList = (index, statement) => {
  for (const specifier of statement.specifiers) {
    const exported = nameOf(specifier.exported);
    const local = nameOf(specifier.local);
    index.exports.set(
      exported,
      statement.source === null
        ? { local }
        : { reexport: { source: statement.source.value, imported: local } },
    );
  }
};

const indexExport = (index, statement, text) => {
  if (statement.type === 'ExportAllDeclaration') {
    if (statement.exported === null) {
      index.starSources.push(statement.source.value);
    } else {
      index.exports.set(nameOf(statement.exported), {
        reexport: { source: statement.source.value, imported: WHOLE_MODULE },
      });
    }
    return;
  }
  if (statement.type === 'ExportDefaultDeclaration') {
    addDeclaration(index, DEFAULT_EXPORT, identifiersIn(text));
    index.exports.set(DEFAULT_EXPORT, { local: DEFAULT_EXPORT });
    return;
  }
  if (statement.declaration) {
    for (const name of declaredNames(statement.declaration)) {
      addDeclaration(index, name, identifiersIn(text));
      index.exports.set(name, { local: name });
    }
    return;
  }
  indexExportList(index, statement);
};

const indexStatement = (index, statement, text) => {
  if (statement.type === 'ImportDeclaration') return indexImport(index, statement);
  if (statement.type.startsWith('Export')) return indexExport(index, statement, text);
  const declares = statement.type === 'VariableDeclaration' || 'id' in statement;
  const names = declares ? declaredNames(statement) : [];
  if (names.length === 0) {
    for (const token of identifiersIn(text)) index.eagerTokens.add(token);
    return undefined;
  }
  for (const name of names) addDeclaration(index, name, identifiersIn(text));
  return undefined;
};

const indexOfFile = (file) => {
  const source = readFileSync(file, 'utf8');
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) {
    throw new Error(
      `${file} cannot be parsed (${errors[0].message}). Fix the syntax error. Do not hand-edit feature-map.json.`,
    );
  }
  const index = createIndex();
  for (const statement of program.body) {
    indexStatement(index, statement, source.slice(statement.start, statement.end));
  }
  index.dynamicSources = [...source.matchAll(DYNAMIC_IMPORT)].map((match) => match[2]);
  return index;
};

/*
 * Reach at the level of names, not files: a file is reached only when a name that something reached
 * actually uses is declared in it, so importing one schema from a big validation file does not pull
 * in the files that file's other schemas import. A name counts as used when it appears as an
 * identifier in the declaration of a name already used; this over-reaches (a word in a string
 * counts) and never under-reaches.
 */
export const createSymbolReach = ({ isParsedFile, resolveImport, isRouteFile }) => {
  const indexes = new Map();
  const indexFor = (file) => {
    if (!indexes.has(file)) indexes.set(file, indexOfFile(file));
    return indexes.get(file);
  };

  return (seeds) => {
    const resolveTarget = (specifier, fromFile) => {
      const target = resolveImport(specifier, fromFile);
      const isOtherRouteFile =
        target !== undefined && isRouteFile(target) && !seeds.includes(target);
      return isOtherRouteFile ? undefined : target;
    };
    const reachedFiles = new Set();
    const needed = new Set();
    const started = new Set();
    const pending = [];
    const need = (file, kind, name) => {
      const key = `${file}\0${kind}\0${name}`;
      if (needed.has(key)) return;
      needed.add(key);
      pending.push({ file, kind, name });
    };
    const needTarget = (specifier, fromFile, kind, name) => {
      const target = resolveTarget(specifier, fromFile);
      if (target !== undefined) need(target, kind, name);
    };
    const start = (file) => {
      if (started.has(file)) return;
      started.add(file);
      reachedFiles.add(file);
      if (!isParsedFile(file)) return;
      const index = indexFor(file);
      for (const source of index.eagerSources) needTarget(source, file, 'export', WHOLE_MODULE);
      if (!isRouteFile(file)) {
        for (const source of index.dynamicSources) needTarget(source, file, 'export', WHOLE_MODULE);
      }
      for (const token of index.eagerTokens) need(file, 'local', token);
    };
    const needLocal = (file, name) => {
      const index = indexFor(file);
      const imported = index.imports.get(name);
      if (imported !== undefined) {
        needTarget(imported.source, file, 'export', imported.imported);
      }
      for (const token of index.declarations.get(name) ?? []) {
        if (token !== name) need(file, 'local', token);
      }
    };
    const needExport = (file, name) => {
      const index = indexFor(file);
      if (name === WHOLE_MODULE) {
        for (const exported of index.exports.keys()) need(file, 'export', exported);
        for (const source of index.starSources) needTarget(source, file, 'export', WHOLE_MODULE);
        for (const declared of index.declarations.keys()) need(file, 'local', declared);
        return;
      }
      const found = index.exports.get(name);
      if (found?.local !== undefined) need(file, 'local', found.local);
      if (found?.reexport !== undefined) {
        needTarget(found.reexport.source, file, 'export', found.reexport.imported);
      }
      if (found === undefined) {
        for (const source of index.starSources) needTarget(source, file, 'export', name);
      }
    };

    for (const seed of seeds) {
      start(seed);
      if (isParsedFile(seed)) need(seed, 'export', WHOLE_MODULE);
    }
    for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
      start(item.file);
      if (!isParsedFile(item.file)) continue;
      if (item.kind === 'local') needLocal(item.file, item.name);
      else needExport(item.file, item.name);
    }
    return reachedFiles;
  };
};
