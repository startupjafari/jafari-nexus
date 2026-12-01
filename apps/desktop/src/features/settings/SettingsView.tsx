import type { Theme, UiDensity } from '@jafari-nexus/shared-types';

import { PageHeader } from '../../components/PageHeader';
import { cn } from '../../shared/lib/utils';
import { describeError } from '../../ipc/errors';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/toasts';
import { HotkeysSection } from './HotkeysSection';
import { LogsSection } from './LogsSection';
import { SecretsSection } from './SecretsSection';
import { TerminalSettingsSection, Toggle } from './TerminalSettingsSection';
import { ListSkeleton } from '../../components/ListSkeleton';

const THEMES: { value: Theme; label: string }[] = [
  { value: 'dark', label: 'Тёмная' },
  { value: 'light', label: 'Светлая' },
  { value: 'system', label: 'Как в системе' },
];

const DENSITIES: { value: UiDensity; label: string }[] = [
  { value: 'compact', label: 'Компактная' },
  { value: 'comfortable', label: 'Обычная' },
];

export function SettingsView() {
  const { settings, save } = useSettings();

  async function apply(patch: Parameters<typeof save>[0]) {
    try {
      await save(patch);
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  return (
    <>
      <PageHeader title="Настройки" subtitle="Хранятся локально в базе Nexus" />
      <div className="flex-1 overflow-auto bg-background p-4">
        {!settings ? (
          <ListSkeleton rows={4} className="mx-auto max-w-3xl" />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            <Section title="Внешний вид" subtitle="Тема и плотность интерфейса">
              <Row label="Тема">
                <Segments
                  label="Тема"
                  options={THEMES}
                  value={settings.theme}
                  onChange={(theme) => apply({ theme })}
                />
              </Row>
              <Row
                label="Плотность интерфейса"
                hint="Обычная — кнопки и строки крупнее, удобнее на сенсорном экране"
              >
                <Segments
                  label="Плотность интерфейса"
                  options={DENSITIES}
                  value={settings.uiDensity}
                  onChange={(uiDensity) => apply({ uiDensity })}
                />
              </Row>
            </Section>
            <Section title="Запуск" subtitle="Что Nexus делает при открытии и закрытии">
              <Toggle
                label="Восстанавливать вкладки и панели"
                hint="Локальные терминалы запускаются заново; SSH-панели ждут нажатия «Подключить»"
                checked={settings.restoreOnStartup}
                onChange={(restoreOnStartup) => apply({ restoreOnStartup })}
              />
              <Toggle
                label="Спрашивать перед закрытием с активными сессиями"
                hint="Закрытие окна завершает локальные терминалы и SSH-подключения"
                checked={settings.confirmCloseWithSessions}
                onChange={(confirmCloseWithSessions) => apply({ confirmCloseWithSessions })}
              />
            </Section>
            <Section title="Уведомления" subtitle="Когда окно Nexus в фоне">
              <Toggle
                label="Системные уведомления"
                hint="Только пока окно не в фокусе: потеряно SSH-соединение, остановился туннель, закончилась долгая передача файлов или передача не удалась"
                checked={settings.systemNotifications}
                onChange={(systemNotifications) => apply({ systemNotifications })}
              />
            </Section>
            <TerminalSettingsSection
              value={settings.terminal}
              onChange={(patch) => apply({ terminal: { ...settings.terminal, ...patch } })}
            />
            <LogsSection
              value={settings.sessionLogging}
              onChange={(patch) =>
                apply({ sessionLogging: { ...settings.sessionLogging, ...patch } })
              }
            />
            <HotkeysSection
              value={settings.keybindings}
              onChange={(keybindings) => apply({ keybindings })}
            />
            <SecretsSection />
          </div>
        )}
      </div>
    </>
  );
}

/** A choice of a few values shown side by side (radio group), applied at once. */
function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-(--control-sm) rounded-md px-3 text-sm font-medium transition-colors',
            value === o.value
              ? 'bg-card text-foreground shadow-sm ring-1 ring-foreground/10'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Settings card in StudentHub's style: title (+ one-line purpose), rows below. */
export function Section({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
      <header className="flex items-start gap-3 border-b border-border px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {actions}
      </header>
      <div className="flex flex-col divide-y divide-border">{children}</div>
    </section>
  );
}

export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-(--row-height) items-center justify-between gap-4 px-4 py-1.5">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
