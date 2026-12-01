import type { Theme } from '@jafari-nexus/shared-types';

import { PageHeader } from '../../components/PageHeader';
import { describeError } from '../../ipc/errors';
import { useSettings } from '../../stores/settings';
import { toast } from '../../stores/toasts';
import { HotkeysSection } from './HotkeysSection';
import { LogsSection } from './LogsSection';
import { SecretsSection } from './SecretsSection';
import { TerminalSettingsSection, Toggle } from './TerminalSettingsSection';

const THEMES: { value: Theme; label: string }[] = [
  { value: 'dark', label: 'Тёмная' },
  { value: 'light', label: 'Светлая' },
  { value: 'system', label: 'Как в системе' },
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
      <div className="flex-1 overflow-auto px-6 py-5">
        {!settings ? (
          <p className="text-muted">Загрузка…</p>
        ) : (
          <div className="flex max-w-2xl flex-col gap-6">
            <Section title="Внешний вид">
              <Row label="Тема">
                <div role="radiogroup" aria-label="Тема" className="flex gap-1">
                  {THEMES.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      role="radio"
                      aria-checked={settings.theme === t.value}
                      onClick={() => apply({ theme: t.value })}
                      className={`h-8 rounded border px-3 text-[13px] ${
                        settings.theme === t.value
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-border text-muted hover:border-border-strong hover:text-fg'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </Row>
            </Section>
            <Section title="Запуск">
              <Toggle
                label="Восстанавливать вкладки и панели"
                hint="Локальные терминалы запускаются заново; SSH-панели ждут нажатия «Подключить»"
                checked={settings.restoreOnStartup}
                onChange={(restoreOnStartup) => apply({ restoreOnStartup })}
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

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-surface">
      <h2 className="border-b border-border px-4 py-2.5 text-xs font-semibold tracking-wide text-muted uppercase">
        {title}
      </h2>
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
    <div className="flex items-center justify-between gap-6 px-4 py-3">
      <div>
        <p className="text-[13px]">{label}</p>
        {hint && <p className="text-xs text-faint">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
