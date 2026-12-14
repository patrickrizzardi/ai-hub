import path from 'node:path';

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/;
const AREAS = ['client', 'server', 'shared'];

function zoneOf(rootRelativePath) {
  const segments = rootRelativePath.split(path.sep);
  const area = segments[0];
  if (!AREAS.includes(area)) return { area: 'other' };
  if (area === 'server' && segments[1] === 'modules' && segments.length > 2) {
    const entryParts = segments.slice(3);
    const entryName =
      entryParts.length === 0
        ? 'index'
        : entryParts.length === 1
          ? entryParts[0].replace(SOURCE_EXTENSION, '')
          : null;
    return { area, moduleName: segments[2], isEntryFile: entryName === 'index' };
  }
  return { area };
}

function aliasTarget(specifier, pathsOption) {
  for (const [aliasPattern, [replacementPattern]] of Object.entries(pathsOption)) {
    if (aliasPattern.endsWith('/*') && specifier.startsWith(aliasPattern.slice(0, -1))) {
      return replacementPattern.slice(0, -1) + specifier.slice(aliasPattern.length - 1);
    }
    if (aliasPattern === specifier) return replacementPattern;
  }
  return null;
}

function resolveTarget(specifier, importerFile, root, pathsOption) {
  if (specifier.startsWith('.')) return path.resolve(path.dirname(importerFile), specifier);
  const aliased = aliasTarget(specifier, pathsOption);
  if (aliased !== null) return path.resolve(root, aliased);
  if (/^(client|server|shared)\//.test(specifier)) return path.resolve(root, specifier);
  return null;
}

function staticSpecifier(sourceNode) {
  if (!sourceNode) return null;
  if (sourceNode.type === 'Literal' && typeof sourceNode.value === 'string') {
    return sourceNode.value;
  }
  const isPlainTemplate =
    sourceNode.type === 'TemplateLiteral' && sourceNode.expressions.length === 0;
  return isPlainTemplate ? sourceNode.quasis[0].value.cooked : null;
}

const TRIPLE_SLASH_PATH_REFERENCE = /^\/\s*<reference\s+path\s*=\s*["']([^"']+)["']/;

function violationMessage(importerZone, targetZone, specifier) {
  if (importerZone.area === 'client' && targetZone.area === 'server') {
    return `client/ imports server/ ("${specifier}"): this code sits on the wrong side, or what it needs belongs in shared/. Move that piece to shared/ and import it from there. Copying the type into client/ or server/, or re-exporting it through another file, is not a fix.`;
  }
  if (importerZone.area === 'server' && targetZone.area === 'client') {
    return `server/ imports client/ ("${specifier}"): this code sits on the wrong side, or what it needs belongs in shared/. Move that piece to shared/ and import it from there. Copying the type into client/ or server/, or re-exporting it through another file, is not a fix.`;
  }
  if (importerZone.area === 'shared' && targetZone.moduleName !== undefined) {
    return `shared/ imports a module ("${specifier}"), and shared/ can't depend on a module. Move the needed piece into shared/, or move this code into the module. Importing the module through another file is not a fix.`;
  }
  const isCrossModule =
    importerZone.moduleName !== undefined &&
    targetZone.moduleName !== undefined &&
    importerZone.moduleName !== targetZone.moduleName;
  if (isCrossModule && !targetZone.isEntryFile) {
    return `module "${importerZone.moduleName}" reaches into the internals of module "${targetZone.moduleName}" ("${specifier}"): a public interface is missing, or code sits in the wrong module. Fix that design, and import "${targetZone.moduleName}" only through server/modules/${targetZone.moduleName}/index.ts. Exporting an internal from index.ts only to silence this is not a fix.`;
  }
  return null;
}

export default {
  meta: { name: 'boundaries' },
  rules: {
    'module-boundaries': {
      meta: {
        type: 'problem',
        schema: [
          {
            type: 'object',
            properties: {
              paths: {
                type: 'object',
                additionalProperties: { type: 'array', items: { type: 'string' } },
              },
            },
            additionalProperties: false,
          },
        ],
      },
      create(context) {
        const root = context.cwd;
        const pathsOption = (context.options[0] && context.options[0].paths) || {};
        const importerZone = zoneOf(path.relative(root, context.filename));

        function check(sourceNode, reportTarget = sourceNode) {
          const specifier = staticSpecifier(sourceNode);
          if (specifier === null) return;
          const target = resolveTarget(specifier, context.filename, root, pathsOption);
          if (target === null) return;
          const targetZone = zoneOf(path.relative(root, target));
          const message = violationMessage(importerZone, targetZone, specifier);
          if (message === null) return;
          if (reportTarget.type === undefined) {
            context.report({ loc: reportTarget, message });
          } else {
            context.report({ node: reportTarget, message });
          }
        }

        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              const match =
                comment.type === 'Line' ? TRIPLE_SLASH_PATH_REFERENCE.exec(comment.value) : null;
              if (match !== null) check({ type: 'Literal', value: match[1] }, comment.loc);
            }
          },
          ImportDeclaration: (node) => check(node.source),
          ExportAllDeclaration: (node) => check(node.source),
          ExportNamedDeclaration: (node) => check(node.source),
          ImportExpression: (node) => check(node.source),
          TSImportType: (node) => check(node.source),
          TSImportEqualsDeclaration: (node) => {
            if (node.moduleReference.type === 'TSExternalModuleReference') {
              check(node.moduleReference.expression);
            }
          },
          CallExpression: (node) => {
            const isRequireCall =
              node.callee.type === 'Identifier' && node.callee.name === 'require';
            if (isRequireCall && node.arguments.length === 1) check(node.arguments[0]);
          },
        };
      },
    },
  },
};
