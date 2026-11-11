import { renderHeader, renderRule } from './libraryText';

/*
 * A note as the agent sees it, in the form rules and runbooks already use, so everything that
 * measures or sends a note goes through the functions here and a note's counts are measured on
 * exactly what is sent. The header (title and readWhen) is what an always-on note costs up front;
 * the full text (title as a heading, then the body) is what a note costs once it is sent.
 */

export const renderNoteHeader = (note: { title: string; readWhen: string }): string =>
  renderHeader({ name: note.title, description: note.readWhen });

export const renderNoteFull = (note: { title: string; body: string }): string =>
  renderRule({ name: note.title, content: note.body });
