import type { Snippet, SnippetInput } from '@jafari-terminal/shared-types';

import { confirmDestructive } from '../../app/confirm';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { toast } from '../../stores/toasts';

/** Snippet commands shared by the pane and its forms; failures become error toasts. */
export const reportError = (e: unknown) => toast.error(describeError(e));

export const toInput = (s: Snippet): SnippetInput => ({
  name: s.name,
  description: s.description,
  command: s.command,
  category: s.category,
  tags: s.tags,
  favorite: s.favorite,
});

export const setFavorite = (s: Snippet, favorite: boolean) =>
  api.snippetUpdate(s.id, { ...toInput(s), favorite }).catch(reportError);

/** Deletes after a native confirmation (the list refreshes on `snippetsChanged`). */
export async function removeSnippet(s: Snippet) {
  const ok = await confirmDestructive({
    title: `Удалить сниппет «${s.name}»?`,
    message: 'Команда будет удалена из списка сниппетов.',
    action: 'Удалить',
  }).catch((e: unknown) => {
    reportError(e);
    return false;
  });
  if (ok) await api.snippetDelete(s.id).catch(reportError);
}
