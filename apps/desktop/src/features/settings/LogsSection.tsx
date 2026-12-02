import { useCallback, useEffect, useState } from 'react';
import { Download, FolderOpen, Trash2 } from 'lucide-react';
import type { LogFileInfo, SessionLogSettings } from '@jafari-terminal/shared-types';

import { Button, IconButton } from '../../components/Button';
import { confirmDestructive } from '../../app/confirm';
import { Dialog, DialogActions } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { api } from '../../ipc/api';
import { openDirectory } from '../../ipc/dialog';
import { describeError } from '../../ipc/errors';
import { toast } from '../../stores/toasts';
import { formatSize } from '../files/format';
import { GroupBlock, Row, Section } from './SettingsView';
import { NumberInput, Toggle } from './TerminalSettingsSection';

const fail = (e: unknown) => toast.error(describeError(e));

export function LogsSection({
  value,
  onChange,
}: {
  value: SessionLogSettings;
  onChange: (patch: Partial<SessionLogSettings>) => void;
}) {
  const [files, setFiles] = useState<LogFileInfo[]>([]);
  const [exporting, setExporting] = useState<string | null>(null);
  const refresh = useCallback(() => api.sessionLogs().then(setFiles, fail), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  async function removeLog(name: string) {
    try {
      const yes = await confirmDestructive({
        title: `Удалить лог «${name}»?`,
        message: 'Файл будет удалён без корзины.',
        action: 'Удалить',
      });
      if (yes) await api.sessionLogDelete(name).then(refresh);
    } catch (e) {
      fail(e);
    }
  }
  return (
    <Section
      title="Логи сессий"
      subtitle="Запись вывода терминала в файл — только по вашему выбору"
    >
      <GroupBlock>
        <p className="text-xs text-muted-foreground">
          Пишется только вывод сессии (не ввод с клавиатуры). Включается для вкладки в её меню,
          палитрой команд или для всех новых сессий ниже. Если команда сама печатает секрет, он
          попадёт в лог.
        </p>
      </GroupBlock>
      <Toggle
        label="Записывать все новые сессии"
        hint="По умолчанию выключено"
        checked={value.autoLog}
        onChange={(autoLog) => onChange({ autoLog })}
      />
      <Toggle
        label="Убирать цвета и управляющие последовательности"
        hint="Читаемый текст вместо сырых ANSI-кодов"
        checked={value.stripAnsi}
        onChange={(stripAnsi) => onChange({ stripAnsi })}
      />
      <Row label="Максимальный размер файла, МиБ" hint="Затем файл ротируется">
        <NumberInput
          label="Максимальный размер файла"
          value={value.maxFileMib}
          min={1}
          max={1024}
          onCommit={(maxFileMib) => onChange({ maxFileMib })}
        />
      </Row>
      <Row label="Хранить файлов на сессию" hint="Самые старые удаляются">
        <NumberInput
          label="Хранить файлов"
          value={value.keepFiles}
          min={1}
          max={100}
          onCommit={(keepFiles) => onChange({ keepFiles })}
        />
      </Row>
      <GroupBlock>
        <div className="mb-2 flex min-h-(--h-md) items-center justify-between gap-4">
          <p className="text-sm font-medium">Файлы логов</p>
          <Button size="sm" onClick={() => void refresh()}>
            Обновить
          </Button>
        </div>
        {files.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-muted-foreground">
            Логов нет. Запись включается в меню вкладки или палитрой команд.
          </p>
        ) : (
          // No scroll of its own: the pane is the one scroll container.
          <ul aria-label="Файлы логов" className="-mx-2 flex flex-col">
            {files.map((f) => (
              <li
                key={f.name}
                aria-label={f.name}
                className="flex h-(--h-md) items-center gap-2 rounded-md px-2 text-xs transition-colors hover:bg-muted"
              >
                <span className="min-w-0 flex-1 truncate font-mono" title={f.name}>
                  {f.name}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {formatSize(f.size)}
                </span>
                <IconButton
                  label={`Экспортировать ${f.name}`}
                  icon={<Download size={16} />}
                  onClick={() => setExporting(f.name)}
                />
                <IconButton
                  label={`Удалить ${f.name}`}
                  icon={<Trash2 size={16} />}
                  className="hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => void removeLog(f.name)}
                />
              </li>
            ))}
          </ul>
        )}
      </GroupBlock>
      <Dialog open={exporting !== null} title="Экспорт лога" onClose={() => setExporting(null)}>
        {exporting && <ExportForm name={exporting} onDone={() => setExporting(null)} />}
      </Dialog>
    </Section>
  );
}

function ExportForm({ name, onDone }: { name: string; onDone: () => void }) {
  const [dir, setDir] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    api.localHome().then(
      (h) => setDir((d) => d || h),
      () => {},
    );
  }, []);

  // The native dialog only returns a folder; the core copies the log there.
  async function browse() {
    setPicking(true);
    try {
      const picked = await openDirectory({
        title: 'Папка для копии лога',
        defaultPath: dir.trim(),
      });
      if (picked) {
        setDir(picked);
        setError(null);
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPicking(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const to = await api.sessionLogExport(name, dir.trim());
          toast.info(`Сохранено: ${to}`);
          onDone();
        } catch (err) {
          setError(describeError(err));
        }
      }}
    >
      <p className="font-mono text-xs break-all text-muted-foreground">{name}</p>
      <Field
        label="Папка назначения (полный путь)"
        error={error}
        hint="Существующий файл не перезаписывается"
      >
        {(id) => (
          <div className="flex gap-2">
            <TextInput
              id={id}
              className="min-w-0 flex-1 font-mono"
              value={dir}
              onChange={(e) => setDir(e.target.value)}
            />
            <Button
              icon={<FolderOpen size={16} />}
              busy={picking}
              title="Выбрать папку"
              onClick={() => void browse()}
            >
              Выбрать…
            </Button>
          </div>
        )}
      </Field>
      <DialogActions
        primary={{ label: 'Сохранить копию', submit: true, disabled: !dir.trim() }}
        cancel={onDone}
      />
    </form>
  );
}
