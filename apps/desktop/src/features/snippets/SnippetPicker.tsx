import { useEffect, useMemo } from 'react';
import { Star, TextCursorInput } from 'lucide-react';

import { formatChord, isMac } from '../../app/platform';
import { chordLabel } from '../../app/shortcuts';
import { describeError } from '../../ipc/errors';
import { useSnippets } from '../../stores/snippets';
import { toast } from '../../stores/toasts';
import { useUi } from '../../stores/ui';
import { QuickPick, type PickItem } from '../palette/QuickPick';
import { startSnippet } from './run';

/** Snippet picker (Ctrl+Shift+L / ⇧⌘L): pick a snippet for the active terminal. */
export function SnippetPicker() {
  const open = useUi((s) => s.snippetPicker);
  const setOpen = useUi((s) => s.setSnippetPicker);
  const { snippets, loaded, load } = useSnippets();
  const paneChord = chordLabel('toggleSnippetsPane');
  useEffect(() => {
    if (open && !loaded) load().catch((e) => toast.error(describeError(e)));
  }, [open, loaded, load]);
  const items = useMemo<PickItem[]>(
    () =>
      snippets.map((s) => ({
        id: s.id,
        label: s.name,
        detail: s.command.split('\n')[0],
        group: [s.category, ...s.tags.map((t) => `#${t}`)].filter(Boolean).join(' '),
        icon: s.favorite ? (
          <Star size={16} className="text-warning" />
        ) : (
          <TextCursorInput size={16} />
        ),
        run: (alt) => startSnippet(s, alt),
      })),
    [snippets],
  );
  return (
    <QuickPick
      open={open}
      label="Сниппеты"
      placeholder="Найти сниппет…"
      items={items}
      onClose={() => setOpen(false)}
      empty={
        snippets.length
          ? 'Ничего не найдено'
          : `Сниппетов пока нет — добавьте их на панели сниппетов${paneChord ? ` (${paneChord})` : ''}`
      }
      footer={`${isMac ? '↩' : 'Enter'} — вставить в терминал · ${formatChord(isMac ? 'Meta+Enter' : 'Ctrl+Enter')} — выполнить · ${isMac ? '⎋' : 'Esc'} — закрыть`}
    />
  );
}
