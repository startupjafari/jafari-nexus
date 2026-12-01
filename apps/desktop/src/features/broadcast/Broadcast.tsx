import { useState } from 'react';
import { Radio, X } from 'lucide-react';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { useBroadcast } from '../../stores/broadcast';
import { useLayout } from '../../stores/layout';
import { sessionTitle, useSessions } from '../../stores/sessions';
import { leaves } from '../workspace/layout';
import { tabTitle } from '../workspace/titles';

/** Explicit selection of the sessions that receive broadcast input. */
export function BroadcastDialog() {
  const { picking, setPicking } = useBroadcast();
  return (
    <Dialog
      open={picking}
      title="Broadcast — ввод в несколько сессий"
      onClose={() => setPicking(false)}
      width={500}
    >
      {picking && <Picker />}
    </Dialog>
  );
}

function Picker() {
  const { ids, enable, disable, setPicking } = useBroadcast();
  const sessions = useSessions((s) => s.sessions);
  const layout = useLayout((s) => s.layout);
  // Where each session is on screen, in screen order.
  const where: Record<string, { label: string; order: number }> = {};
  let order = 0;
  layout.tabs.forEach((t, ti) => {
    const ids = leaves(t.root);
    ids.forEach((p, pi) => {
      const sid = layout.panes[p]?.sessionId;
      if (sid)
        where[sid] = {
          label: `Вкладка ${ti + 1}${ids.length > 1 ? ` · панель ${pi + 1} из ${ids.length}` : ''} — ${tabTitle(layout, t)}`,
          order: order++,
        };
    });
  });
  const live = Object.values(sessions)
    .filter((s) => s.state === 'connected')
    .sort((a, b) => (where[a.id]?.order ?? 1e9) - (where[b.id]?.order ?? 1e9));
  const [chosen, setChosen] = useState<string[]>(ids.filter((id) => sessions[id]));
  const toggle = (id: string) =>
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      <p className="text-muted">
        Всё, что вы напечатаете в <b>любой</b> из выбранных сессий, уйдёт во <b>все</b> выбранные —
        включая Enter, Ctrl+C и вставки. Сниппеты тоже. Остальные сессии ничего не получат.
      </p>
      {live.length < 2 ? (
        <p className="rounded border border-dashed border-border p-4 text-center text-muted">
          Нужно хотя бы две подключённые сессии.
        </p>
      ) : (
        <ul className="flex max-h-64 flex-col gap-1 overflow-auto" aria-label="Сессии">
          {live.map((s) => (
            <li key={s.id}>
              <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-surface-2">
                <input
                  type="checkbox"
                  checked={chosen.includes(s.id)}
                  onChange={() => toggle(s.id)}
                  className="accent-[var(--nx-accent)]"
                />
                <span className="min-w-0 truncate">
                  {where[s.id]?.label ?? sessionTitle(s.id) ?? s.title}
                  {where[s.id] && (
                    <span className="block truncate text-xs text-faint">
                      {sessionTitle(s.id) ?? s.title}
                    </span>
                  )}
                </span>
                <span className="ml-auto text-xs text-faint">
                  {s.kind.type === 'ssh' ? 'SSH' : 'локальный'}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2">
        {ids.length > 0 && (
          <Button
            onClick={() => {
              disable();
              setPicking(false);
            }}
          >
            Выключить broadcast
          </Button>
        )}
        <Button onClick={() => setPicking(false)}>Отмена</Button>
        <Button variant="danger" disabled={chosen.length < 2} onClick={() => enable(chosen)}>
          Включить для {chosen.length}
        </Button>
      </div>
    </div>
  );
}

/** Always-visible bar while broadcast is on. */
export function BroadcastBar() {
  const { ids, disable, setPicking } = useBroadcast();
  useSessions((s) => s.remoteTitles);
  if (ids.length === 0) return null;
  return (
    <div
      role="status"
      aria-label="Broadcast включён"
      className="flex items-center gap-2 border-b border-warning/50 bg-warning-soft px-3 py-1 text-xs"
    >
      <Radio size={13} className="animate-pulse text-warning" />
      <b>BROADCAST</b>
      <span className="truncate text-muted">
        ввод уходит в {ids.length} сесс.:{' '}
        {ids.map((id) => sessionTitle(id) ?? id.slice(0, 6)).join(', ')}
      </span>
      <span className="ml-auto flex gap-1">
        <Button size="sm" onClick={() => setPicking(true)}>
          Изменить
        </Button>
        <Button size="sm" icon={<X size={11} />} onClick={disable}>
          Выключить
        </Button>
      </span>
    </div>
  );
}
