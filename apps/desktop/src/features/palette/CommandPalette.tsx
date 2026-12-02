import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Command,
  History,
  LayoutPanelLeft,
  Server,
  TextCursorInput,
} from 'lucide-react';
import type { HistoryEntry, Workspace } from '@jafari-terminal/shared-types';

import { runAction } from '../../app/actions';
import { formatChord, isMac } from '../../app/platform';
import { ACTIONS, chordLabel, useBindings } from '../../app/shortcuts';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { useSnippets } from '../../stores/snippets';
import { toast } from '../../stores/toasts';
import { useTunnels } from '../../stores/tunnels';
import { useUi } from '../../stores/ui';
import { startSnippet } from '../snippets/run';
import { usePaletteMode, type PaletteMode } from './mode';
import { QuickPick, type PickItem } from './QuickPick';

const fail = (e: unknown) => toast.error(describeError(e));

export function connectProfile(profileId: string) {
  useUi.getState().setView('terminals');
  void useLayout.getState().newTab({ type: 'ssh', profileId });
}

/** What a narrowed palette shows (File → Подключиться…, Открыть workspace…). */
const MODES: Record<
  Exclude<PaletteMode, 'all'>,
  { label: string; placeholder: string; empty: string; groups: string[] }
> = {
  connect: {
    label: 'Подключиться к серверу',
    placeholder: 'Сервер: имя, хост или пользователь…',
    empty: 'Нет таких серверов — добавьте их в боковой панели («Все серверы» → «Добавить сервер…»)',
    groups: ['Недавние', 'Серверы'],
  },
  workspaces: {
    label: 'Открыть workspace',
    placeholder: 'Название workspace…',
    empty: 'Нет сохранённых workspaces',
    groups: ['Workspaces'],
  },
};

/** Ctrl+Shift+P / ⇧⌘P: every action, server, snippet, tunnel and workspace in one list. */
export function CommandPalette() {
  const open = useUi((s) => s.palette);
  const setOpen = useUi((s) => s.setPalette);
  const mode = usePaletteMode((s) => s.mode);
  const profiles = useProfiles((s) => s.profiles);
  const snippets = useSnippets((s) => s.snippets);
  const { tunnels, statuses } = useTunnels();
  const [recent, setRecent] = useState<HistoryEntry[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  // Rows show the current bindings; rebuilt when they change.
  const bindings = useBindings();

  useEffect(() => {
    if (!open) return;
    useSnippets.getState().load().catch(fail);
    useTunnels.getState().load().catch(fail);
    api.historyList(30).then(setRecent, fail);
    api.workspacesList().then(setWorkspaces, fail);
  }, [open]);

  const items = useMemo<PickItem[]>(() => {
    const out: PickItem[] = [];
    const seen = new Set<string>();
    for (const h of recent) {
      if (!h.profileId || seen.has(h.profileId) || !profiles.some((p) => p.id === h.profileId))
        continue;
      seen.add(h.profileId);
      const pid = h.profileId;
      out.push({
        id: `recent:${pid}`,
        label: `Недавнее: ${h.profileName}`,
        detail: `${h.username}@${h.host}:${h.port}`,
        group: 'Недавние',
        keywords: 'recent reconnect',
        icon: <History size={16} />,
        run: () => connectProfile(pid),
      });
      if (seen.size >= 5) break;
    }
    for (const a of ACTIONS) {
      if (a.id === 'palette') continue;
      out.push({
        id: `action:${a.id}`,
        label: a.label,
        group: a.group,
        hint: chordLabel(a.id),
        keywords: a.keywords,
        icon: <Command size={16} />,
        run: () => void runAction(a.action),
      });
    }
    for (const p of profiles) {
      out.push({
        id: `ssh:${p.id}`,
        label: `Подключиться: ${p.name}`,
        detail: `${p.username}@${p.host}${p.port === 22 ? '' : `:${p.port}`}`,
        group: 'Серверы',
        keywords: 'connect ssh server',
        icon: <Server size={16} />,
        run: () => connectProfile(p.id),
      });
    }
    for (const s of snippets) {
      out.push({
        id: `snippet:${s.id}`,
        label: `Сниппет: ${s.name}`,
        detail: s.command.split('\n')[0],
        group: 'Сниппеты',
        keywords: `snippet ${s.tags.join(' ')}`,
        icon: <TextCursorInput size={16} />,
        run: (alt) => startSnippet(s, alt),
      });
    }
    for (const t of tunnels) {
      const state = statuses[t.id]?.state ?? 'stopped';
      const on = state !== 'stopped' && state !== 'error';
      out.push({
        id: `tunnel:${t.id}`,
        label: `${on ? 'Остановить' : 'Запустить'} туннель: ${t.name}`,
        group: 'Туннели',
        keywords: `tunnel ${on ? 'stop' : 'start'}`,
        icon: <ArrowLeftRight size={16} />,
        run: () => void (on ? api.tunnelStop(t.id) : api.tunnelStart(t.id, null)).catch(fail),
      });
    }
    for (const w of workspaces) {
      out.push({
        id: `ws:${w.id}`,
        label: `Открыть workspace: ${w.name}`,
        group: 'Workspaces',
        keywords: 'open workspace',
        icon: <LayoutPanelLeft size={16} />,
        run: async () => {
          try {
            const ws = await api.workspaceOpen(w.id);
            useUi.getState().setView('terminals');
            await useLayout.getState().openWorkspace(ws);
          } catch (e) {
            fail(e);
          }
        },
      });
    }
    return out;
    // `bindings` is not read: it changes when the chords behind `chordLabel` do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recent, profiles, snippets, tunnels, statuses, workspaces, bindings]);

  const narrow = mode === 'all' ? null : MODES[mode];
  const shown = useMemo(
    () => (narrow ? items.filter((i) => i.group && narrow.groups.includes(i.group)) : items),
    [items, narrow],
  );

  return (
    <QuickPick
      open={open}
      label={narrow?.label ?? 'Палитра команд'}
      placeholder={narrow?.placeholder ?? 'Команда, сервер, сниппет, туннель…'}
      items={shown}
      empty={narrow?.empty}
      onClose={() => {
        setOpen(false);
        usePaletteMode.setState({ mode: 'all' });
      }}
      footer={
        narrow
          ? `↑↓ — выбор · ${isMac ? '↩' : 'Enter'} — открыть · ${isMac ? '⎋' : 'Esc'} — закрыть`
          : `↑↓ — выбор · ${isMac ? '↩' : 'Enter'} — выполнить · ${formatChord(isMac ? 'Meta+Enter' : 'Ctrl+Enter')} — сниппет сразу выполнить · ${isMac ? '⎋' : 'Esc'} — закрыть`
      }
    />
  );
}
