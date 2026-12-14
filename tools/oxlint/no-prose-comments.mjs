const ALLOWED_LINE_AND_BLOCK = [
  /^\s*(oxlint|eslint)-disable(-next-line|-line)?(\s|$)/,
  /^\s*(oxlint|eslint)-enable(\s|$)/,
  /^\s*prettier-ignore(\s|$)/,
  /^\s*cspell:/i,
  /^\s*jscpd:ignore-(start|end)(\s|$)/,
];
const ALLOWED_LINE = [
  ...ALLOWED_LINE_AND_BLOCK,
  /^\s*@ts-expect-error\s+\S/,
  /^\/\s*<reference\s.*\/>\s*$/,
];
const ALLOWED_BLOCK = [
  ...ALLOWED_LINE_AND_BLOCK,
  /^\s*[@#]__PURE__(\s|$)/,
  /^\s*@vite-ignore(\s|$)/,
  /^\*[\s*]*@(public|internal|beta|alias)(\s|$)/,
];

export default {
  meta: { name: 'local' },
  rules: {
    'no-prose-comments': {
      meta: { type: 'problem' },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (comment.type === 'Shebang') continue;
              const allowed = comment.type === 'Line' ? ALLOWED_LINE : ALLOWED_BLOCK;
              if (allowed.some((pattern) => pattern.test(comment.value))) continue;
              context.report({
                loc: comment.loc,
                message:
                  'Code that needs a comment is unclear code (Self-Documenting Code Protocol). Make the code say it: rename, restructure, or move the why into a test named for it, a rule or the commit message. Rewording the comment, or hiding it in a string or a name, is not a fix.',
              });
            }
          },
        };
      },
    },
  },
};
