import { useEffect, useState } from 'react';
import { CheckCircle2, CircleSlash, Stethoscope, XCircle } from 'lucide-react';
import type { ProbeReport, ProbeStage, ProfileProbe } from '@jafari-terminal/shared-types';

import { Button } from '../../components/Button';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { Row, Section } from '../settings/SettingsView';
import { Choice } from '../../components/Choice';

const STAGES: { stage: ProbeStage; label: string }[] = [
  { stage: 'dns', label: 'DNS' },
  { stage: 'tcp', label: 'TCP' },
  { stage: 'banner', label: 'SSH-сервер' },
  { stage: 'hostKey', label: 'Ключ хоста' },
  { stage: 'auth', label: 'Методы входа' },
];

type StepState = 'ok' | 'failed' | 'skipped';

/** What each stage of a probe shows; pure, so it is unit-tested. */
export function probeSteps(
  r: ProbeReport,
): { stage: ProbeStage; label: string; state: StepState; text: string }[] {
  const failedAt = r.failure ? STAGES.findIndex((s) => s.stage === r.failure?.stage) : -1;
  const ms = (v: number | null) => (v === null ? '' : ` · ${v.toFixed(1)} мс`);
  return STAGES.map(({ stage, label }, i) => {
    const state: StepState =
      failedAt === -1 || i < failedAt ? 'ok' : i === failedAt ? 'failed' : 'skipped';
    if (state === 'failed') {
      let text = describeError({ code: r.failure!.code, message: r.failure!.message });
      if (stage === 'hostKey' && r.hostKey) text += ` Отпечаток: ${r.hostKey.fingerprint}`;
      return { stage, label, state, text };
    }
    if (state === 'skipped') return { stage, label, state, text: 'не проверялось' };
    switch (stage) {
      case 'dns':
        return { stage, label, state, text: `${r.addresses.join(', ')}${ms(r.dnsMs)}` };
      case 'tcp':
        return { stage, label, state, text: `${r.connectedTo ?? ''}${ms(r.tcpMs)}` };
      case 'banner':
        return { stage, label, state, text: r.banner ?? '' };
      case 'hostKey':
        return {
          stage,
          label,
          state,
          text: `доверенный · ${r.hostKey?.algorithm ?? ''} ${r.hostKey?.fingerprint ?? ''}${ms(r.handshakeMs)}`,
        };
      case 'auth':
        return { stage, label, state, text: (r.authMethods ?? []).join(', ') || '—' };
    }
  });
}

export function ConnectionCheck() {
  const { profiles, load, loaded } = useProfiles();
  const [profileId, setProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProfileProbe | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) load().catch((e) => setError(describeError(e)));
  }, [loaded, load]);
  // Until the user picks one, the first profile is selected.
  const selected = profiles.some((p) => p.id === profileId) ? profileId : (profiles[0]?.id ?? '');

  async function check() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.profileProbe(selected));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Проверка подключения"
      subtitle="DNS → TCP → SSH → ключ хоста → методы входа, без входа на сервер"
    >
      <Row label="Сервер" hint="Проверка не вводит пароль и ничего не меняет">
        <div className="flex items-center gap-2">
          <Choice
            label="Сервер для проверки"
            className="max-w-72 min-w-56"
            value={selected}
            onChange={setProfileId}
            disabled={profiles.length === 0}
            placeholder="Нет сохранённых серверов"
            options={profiles.map((p) => ({
              value: p.id,
              label: `${p.name} — ${p.username}@${p.host}:${p.port}`,
            }))}
          />
          <Button
            icon={<Stethoscope size={16} />}
            busy={busy}
            disabled={!selected || busy}
            onClick={check}
          >
            Проверить
          </Button>
        </div>
      </Row>
      {error && <p className="px-4 py-3 text-sm text-destructive">{error}</p>}
      {result && (
        <div className="px-4 py-3" data-testid="probe-result">
          {result.jump && (
            <>
              <p className="mb-2 text-xs text-muted-foreground">
                Jump host (целевой сервер за ним напрямую не проверяется)
              </p>
              <Steps report={result.jump} />
            </>
          )}
          {result.target && <Steps report={result.target} />}
        </div>
      )}
    </Section>
  );
}

function Steps({ report }: { report: ProbeReport }) {
  return (
    <ul className="flex flex-col gap-2 text-sm">
      <li className="font-mono text-xs text-muted-foreground" data-selectable>
        {report.host}:{report.port}
      </li>
      {probeSteps(report).map((s) => (
        <li key={s.stage} className="flex items-start gap-2" data-state={s.state}>
          {/* A line-high box centres the icon on the first line of text. */}
          <span className="flex h-5 shrink-0 items-center">
            {s.state === 'ok' && <CheckCircle2 size={16} className="text-success" />}
            {s.state === 'failed' && <XCircle size={16} className="text-destructive" />}
            {s.state === 'skipped' && (
              <CircleSlash size={16} className="text-muted-foreground/70" />
            )}
          </span>
          <span className="w-28 shrink-0 text-muted-foreground">{s.label}</span>
          <span
            className={`min-w-0 font-mono text-xs break-all ${s.state === 'skipped' ? 'text-muted-foreground/70' : ''}`}
            data-selectable
          >
            {s.text}
          </span>
        </li>
      ))}
    </ul>
  );
}
