import { useEffect, useState } from 'react';
import { FolderOpen, LayoutGrid, Save, Trash2 } from 'lucide-react';
import type { Workspace } from '@jafari-nexus/shared-types';

import { SHORTCUT_LABELS } from '../../app/shortcuts';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { MenuButton, type MenuEntry } from '../../components/Menu';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useLayout } from '../../stores/layout';
import { toast } from '../../stores/toasts';
import { useUi } from '../../stores/ui';
import { toWorkspaceLayout } from './layout';
import { Checkbox } from '../../shared/ui/checkbox';

export function WorkspaceMenu() {
  const [list, setList] = useState<Workspace[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Workspace | null>(null);

  const refresh = () => api.workspacesList().then(setList, (e) => toast.error(describeError(e)));
  useEffect(() => {
    void refresh();
  }, []);
  // Ctrl+Shift+S anywhere opens the save dialog.
  useEffect(
    () =>
      useUi.subscribe((s, prev) => {
        if (s.saveWorkspaceRequest !== prev.saveWorkspaceRequest) setSaving(true);
      }),
    [],
  );

  const items = (): MenuEntry[] => [
    {
      label: 'Сохранить как workspace…',
      hint: SHORTCUT_LABELS.saveWorkspace,
      icon: <Save size={13} />,
      disabled: useLayout.getState().layout.tabs.length === 0,
      onSelect: () => setSaving(true),
    },
    ...(list.length ? ['separator' as const, { heading: 'Открыть (вкладки добавятся)' }] : []),
    ...list.map((w) => ({
      label: w.name,
      hint: w.autoConnect ? 'автоподключение' : `${w.layout.tabs.length} вкл.`,
      icon: <FolderOpen size={13} />,
      onSelect: async () => {
        try {
          const ws = await api.workspaceOpen(w.id);
          await useLayout.getState().openWorkspace(ws);
          void refresh();
        } catch (e) {
          toast.error(describeError(e));
        }
      },
    })),
    ...(list.length ? ['separator' as const] : []),
    ...list.map((w) => ({
      label: `Удалить «${w.name}»`,
      icon: <Trash2 size={13} />,
      danger: true,
      onSelect: () => setDeleting(w),
    })),
  ];

  return (
    <>
      <MenuButton
        label="Workspaces"
        items={items}
        align="right"
        className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted"
      >
        <LayoutGrid size={15} /> Workspace
      </MenuButton>
      <SaveWorkspaceDialog
        open={saving}
        onClose={() => setSaving(false)}
        onSaved={() => {
          setSaving(false);
          void refresh();
        }}
      />
      <Dialog
        open={deleting !== null}
        title="Удалить workspace?"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Отмена</Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (!deleting) return;
                try {
                  await api.workspaceDelete(deleting.id);
                  toast.success(`Workspace «${deleting.name}» удалён`);
                  void refresh();
                } catch (e) {
                  toast.error(describeError(e));
                }
                setDeleting(null);
              }}
            >
              Удалить
            </Button>
          </>
        }
      >
        <p className="text-[13px]">
          Сохранённая раскладка <b>{deleting?.name}</b> будет удалена. Открытые вкладки не
          закрываются.
        </p>
      </Dialog>
    </>
  );
}

function SaveWorkspaceDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <Dialog open={open} title="Сохранить workspace" onClose={onClose} width={460}>
      {open && <SaveForm onCancel={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function SaveForm({ onCancel, onSaved }: { onCancel: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [autoConnect, setAutoConnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const layout = useLayout((s) => s.layout);
  const ssh = Object.values(layout.panes).filter((p) => p.spec.type === 'ssh').length;

  return (
    <form
      noValidate
      className="flex flex-col gap-3.5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const ws = await api.workspaceSave(name, toWorkspaceLayout(layout), autoConnect);
          toast.success(`Workspace «${ws.name}» сохранён`);
          onSaved();
        } catch (err) {
          setError(describeError(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-xs text-muted-foreground">
        Сохраняются вкладки ({layout.tabs.length}), расположение панелей и что в них запущено.
        Пароли и содержимое терминалов не сохраняются. Workspace с тем же именем будет перезаписан.
      </p>
      <Field label="Название" error={error}>
        {(id) => (
          <TextInput
            id={id}
            value={name}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <label className="flex items-start gap-2 text-[13px]">
        <Checkbox
          checked={autoConnect}
          onCheckedChange={(c) => setAutoConnect(c === true)}
          className="mt-0.5"
        />
        <span>
          Подключать SSH-панели сразу при открытии
          <span className="block text-xs text-muted-foreground/70">
            {ssh ? `SSH-панелей: ${ssh}. ` : ''}Без галочки они ждут нажатия «Подключить».
          </span>
        </span>
      </label>
      <div className="flex justify-end gap-2 pt-1">
        <Button onClick={onCancel}>Отмена</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
          Сохранить
        </Button>
      </div>
    </form>
  );
}
