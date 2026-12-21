export type RepoRender = 'markdown' | 'html' | 'text';

export const repoRenderOf = (path: string): RepoRender => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name.endsWith('.md') || name.endsWith('.markdown')) {
    return 'markdown';
  }
  if (name.endsWith('.html') || name.endsWith('.htm')) {
    return 'html';
  }
  return 'text';
};
