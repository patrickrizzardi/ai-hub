const DIRECTIVE = /^\s*(?:oxlint|eslint)-disable(-next-line|-line)?(?:\s+([^]*))?$/;
const GUARDED_RULE_PREFIXES = ['boundaries/', 'local/', 'guard/', 'events/'];
const MESSAGE =
  'Disabling a guarded rule (a blanket disable, or a boundaries/, local/ or guard/ rule) hides the problem it reports. Fix what the rule reports. If the rule itself is wrong, say so in your report.';

function reportPosition(directiveScope, commentLoc) {
  if (directiveScope !== '-line') return commentLoc.start;
  return { line: commentLoc.start.line, column: 0 };
}

export default {
  meta: { name: 'guard' },
  rules: {
    'no-rule-bypass': {
      meta: { type: 'problem' },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              const match = DIRECTIVE.exec(comment.value);
              if (match === null) continue;
              const ruleList = (match[2] ?? '').split('--')[0].trim();
              const ruleNames = ruleList === '' ? [] : ruleList.split(/\s*,\s*|\s+/);
              const isBlanket = ruleNames.length === 0;
              const namesGuardedRule = ruleNames.some((ruleName) =>
                GUARDED_RULE_PREFIXES.some((prefix) => ruleName.startsWith(prefix)),
              );
              if (!isBlanket && !namesGuardedRule) continue;
              const position = reportPosition(match[1], comment.loc);
              context.report({ loc: { start: position, end: position }, message: MESSAGE });
            }
          },
        };
      },
    },
  },
};
