import { useState, type ReactNode } from 'react';
import { FolderTree, Pencil, Play, Server } from 'lucide-react';
import type { SshProfile } from '@jafari-terminal/shared-types';

import { Button } from '../../components/Button';
import { GroupIcon } from '../../components/GroupIcon';
import { cn } from '../../shared/lib/utils';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { connectServer, openServerSftp } from '../connections/commands';
import { editProfile } from '../connections/editors';
import { SESSION_DOT, SESSION_TEXT } from '../connections/status';
import { readWidth, Splitter, writeWidth } from '../sidebar/Splitter';
import { formatWhen, hostPort } from './scope';

const WIDTH_KEY = 'jafari-terminal.inspector.width';
export const INSPECTOR_MIN = 240;
export const INSPECTOR_MAX = 480;
const INSPECTOR_DEFAULT = 300;

const AUTH: Record<SshProfile['authMethod'], string> = {
  password: 'пароль',
  key: 'файл ключа',
  agent: 'ssh-agent',
};

/**
 * The servers view's right pane (GNOME «utility pane»): the focused server's
 * properties and its commands, or what a multiple selection can do. Resizable
 * from its left edge; the width is remembered.
 */
export function Inspector({
  selected,
  focused,
}: {
  selected: readonly SshProfile[];
  focused: string | null;
}) {
  const [width, setWidth] = useState(() =>
    readWidth(WIDTH_KEY, INSPECTOR_DEFAULT, INSPECTOR_MIN, INSPECTOR_MAX),
  );
  const profiles = useProfiles((s) => s.profiles);
  const current =
    selected.length > 1 ? null : (profiles.find((p) => p.id === focused) ?? selected[0] ?? null);

  return (
    <aside
      aria-label="Инспектор"
      className="relative flex shrink-0 flex-col border-l border-border bg-sidebar"
      style={{ width }}
    >
      <Splitter
        label="Ширина инспектора"
        value={width}
        min={INSPECTOR_MIN}
        max={INSPECTOR_MAX}
        fallback={INSPECTOR_DEFAULT}
        grow={-1}
        onChange={setWidth}
        onCommit={(w) => writeWidth(WIDTH_KEY, w)}
        className="-left-1"
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {selected.length > 1 ? (
          <Many list={selected} />
        ) : current ? (
          <Properties p={current} />
        ) : (
          <p className="pt-8 text-center text-sm text-muted-foreground">
            Выберите сервер, чтобы увидеть его свойства
          </p>
        )}
      </div>
    </aside>
  );
}

function Many({ list }: { list: readonly SshProfile[] }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">Выбрано серверов: {list.length}</p>
      <Button
        variant="primary"
        icon={<Play size={12} />}
        onClick={() => {
          void (async () => {
            for (const p of list) await connectServer(p.id);
          })();
        }}
      >
        Подключить все
      </Button>
      <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
        {list.map((p) => (
          <li key={p.id} className="truncate">
            {p.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </>
  );
}

function Properties({ p }: { p: SshProfile }) {
  const groups = useGroups((s) => s.groups);
  const profiles = useProfiles((s) => s.profiles);
  const sessions = useSessions((s) => s.sessions);
  const group = groups.find((g) => g.id === p.groupId);
  const jump = p.jumpProfileId ? profiles.find((x) => x.id === p.jumpProfileId) : undefined;
  const open = Object.values(sessions).filter(
    (s) => s.kind.type === 'ssh' && s.kind.profileId === p.id,
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
        >
          <Server size={16} />
        </span>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{p.name}</h2>
          <p className="truncate font-mono text-xs text-muted-foreground" data-selectable>
            {p.username}@{hostPort(p)}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          size="sm"
          icon={<Play size={12} />}
          onClick={() => void connectServer(p.id)}
        >
          Подключить
        </Button>
        <Button size="sm" icon={<Pencil size={12} />} onClick={() => editProfile(p)}>
          Изменить…
        </Button>
        <Button size="sm" icon={<FolderTree size={12} />} onClick={() => void openServerSftp(p.id)}>
          Открыть SFTP
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5">
        <Row label="Группа">
          {group ? (
            <span className="inline-flex items-center gap-1.5">
              <GroupIcon icon={group.icon} color={group.color} size={12} />
              {group.name}
            </span>
          ) : (
            'без группы'
          )}
        </Row>
        <Row label="Хост">
          <span className="font-mono text-xs" data-selectable>
            {p.host}
          </span>
        </Row>
        <Row label="Порт">{p.port}</Row>
        <Row label="Пользователь">
          <span className="font-mono text-xs">{p.username}</span>
        </Row>
        <Row label="Вход">
          {AUTH[p.authMethod]}
          {p.authMethod === 'password' && (p.passwordSaved ? ' · сохранён' : ' · спросит')}
        </Row>
        {p.authMethod === 'key' && (
          <Row label="Ключ">
            <span className="font-mono text-xs" data-selectable>
              {p.keyPath || '—'}
            </span>
          </Row>
        )}
        <Row label="Jump host">{jump ? jump.name : 'напрямую'}</Row>
        <Row label="Keep-alive">
          {p.keepaliveSecs > 0
            ? `каждые ${p.keepaliveSecs} с, до ${p.keepaliveMax} пропусков`
            : 'выключен'}
        </Row>
        <Row label="Таймаут">{p.connectTimeoutSecs} с</Row>
        <Row label="Обрыв">{p.autoReconnect ? 'переподключаться' : 'не переподключаться'}</Row>
        <Row label="Терминал">
          <span className="font-mono text-xs">{p.termType}</span>
        </Row>
        <Row label="Сессии">
          {open.length === 0 ? (
            'нет открытых'
          ) : (
            <ul className="flex flex-col gap-0.5">
              {open.map((s) => (
                <li key={s.id} className="flex items-center gap-1.5">
                  <span aria-hidden className={cn('size-1.5 rounded-full', SESSION_DOT[s.state])} />
                  {SESSION_TEXT[s.state]}
                </li>
              ))}
            </ul>
          )}
        </Row>
        <Row label="Подключался">{formatWhen(p.lastConnectedAt)}</Row>
        <Row label="Создан">{formatWhen(p.createdAt)}</Row>
        <Row label="Изменён">{formatWhen(p.updatedAt)}</Row>
      </dl>
      {p.notes.trim() && (
        <section aria-label="Заметки" className="flex flex-col gap-1">
          <h3 className="text-xs text-muted-foreground">Заметки</h3>
          <p className="text-sm whitespace-pre-wrap" data-selectable>
            {p.notes}
          </p>
        </section>
      )}
    </div>
  );
}
