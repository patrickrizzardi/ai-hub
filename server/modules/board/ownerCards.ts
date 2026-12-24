import type Task from '../../database/models/Task';
import { BOARD_TITLE_MAX } from '../../../shared/validation/Board';
import { neutralizePromptTags } from '../notes';
import { insertTask } from './tasks';
import type { Write } from './write';

const cutTitle = (title: string): string =>
  title.length <= BOARD_TITLE_MAX ? title : `${title.slice(0, BOARD_TITLE_MAX - 1).trimEnd()}…`;

export const fileOwnerCard = async (
  write: Write,
  card: { title: string; notes: string; projectId: number },
): Promise<Task> =>
  insertTask(
    write,
    { kind: 'owner' },
    {
      title: cutTitle(neutralizePromptTags(card.title)),
      notes: card.notes,
      projectId: card.projectId,
    },
  );
