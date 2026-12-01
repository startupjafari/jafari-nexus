import { useEffect, useState } from 'react';
import { Gauge, Timer } from 'lucide-react';
import type { AppInfo } from '@jafari-nexus/shared-types';

import { Button } from '../../components/Button';
import { PageHeader } from '../../components/PageHeader';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { toast } from '../../stores/toasts';
import { Row, Section } from '../settings/SettingsView';
import { ConnectionCheck } from './ConnectionCheck';
import { ReportSection } from './ReportSection';
import { measureLatency, measureThroughput, type LatencyStats } from './measure';

const MiB = 1 << 20;

export function DiagnosticsView() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [latency, setLatency] = useState<LatencyStats | null>(null);
  const [throughput, setThroughput] = useState<Awaited<
    ReturnType<typeof measureThroughput>
  > | null>(null);
  const [running, setRunning] = useState<'latency' | 'throughput' | null>(null);

  useEffect(() => {
    api.appInfo().then(setInfo, (e) => toast.error(describeError(e)));
  }, []);

  async function run<T>(kind: 'latency' | 'throughput', f: () => Promise<T>, set: (v: T) => void) {
    setRunning(kind);
    try {
      set(await f());
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setRunning(null);
    }
  }

  return (
    <>
      <PageHeader title="Диагностика" subtitle="Сборка, проверка подключений, отчёт и замеры IPC" />
      <div className="flex-1 overflow-auto bg-background px-6 py-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-5">
          <Section title="Приложение" subtitle="Сборка, платформа и где лежат данные">
            {info ? (
              <dl className="grid grid-cols-[160px_1fr] gap-x-4 gap-y-2.5 px-5 py-4 text-sm">
                <Item k="Версия" v={`${info.version}${info.debugBuild ? ' (debug)' : ''}`} />
                <Item k="Платформа" v={`${info.os} / ${info.arch}`} />
                <Item k="SQLite" v={`${info.sqliteVersion}, схема v${info.schemaVersion}`} />
                <Item
                  k="Графика"
                  v={
                    info.softwareGl
                      ? 'программный GL: терминалы без WebGL, композитинг выключен'
                      : 'аппаратное ускорение'
                  }
                />
                {info.portable && <Item k="Режим" v="Portable (данные рядом с программой)" />}
                <Item k="База данных" v={info.database} mono />
                <Item k="Журналы" v={info.logDir} mono />
              </dl>
            ) : (
              <p className="px-4 py-3 text-muted-foreground">Загрузка…</p>
            )}
          </Section>

          <ConnectionCheck />
          <ReportSection />

          <Section
            title="IPC: задержка команды"
            subtitle="Для разработчиков: скорость связи окна с ядром"
          >
            <Row label="200 последовательных вызовов ipc_ping" hint="UI → Core → UI">
              <Button
                icon={<Timer size={14} />}
                busy={running === 'latency'}
                disabled={running !== null}
                onClick={() => run('latency', () => measureLatency(200), setLatency)}
              >
                Замерить
              </Button>
            </Row>
            {latency && (
              <p
                className="px-4 py-3 font-mono text-xs"
                data-testid="latency-result"
                data-selectable
              >
                среднее {latency.avgMs.toFixed(3)} мс · p50 {latency.p50Ms.toFixed(3)} мс · p95{' '}
                {latency.p95Ms.toFixed(3)} мс · макс {latency.maxMs.toFixed(3)} мс
              </p>
            )}
          </Section>

          <Section
            title="IPC: пропускная способность канала"
            subtitle="Для разработчиков: поток вывода терминала"
          >
            <Row
              label="64 МиБ кадрами по 64 КиБ с подтверждениями"
              hint="Тот же путь и flow control, что у вывода терминала"
            >
              <Button
                icon={<Gauge size={14} />}
                busy={running === 'throughput'}
                disabled={running !== null}
                onClick={() =>
                  run('throughput', () => measureThroughput(64 * MiB, 64 * 1024), setThroughput)
                }
              >
                Замерить
              </Button>
            </Row>
            {throughput && (
              <p
                className="px-4 py-3 font-mono text-xs"
                data-testid="throughput-result"
                data-selectable
              >
                {throughput.mibPerSec.toFixed(1)} МиБ/с · {throughput.frames} кадров за{' '}
                {throughput.elapsedMs.toFixed(0)} мс · в полёте максимум{' '}
                {(throughput.peakUnacked / 1024).toFixed(0)} КиБ (порог{' '}
                {(throughput.highWatermark / 1024).toFixed(0)} КиБ) · получено{' '}
                {(throughput.receivedBytes / MiB).toFixed(1)} МиБ
              </p>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

function Item({ k, v, mono = false }: { k: string; v: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{k}</dt>
      <dd className={`truncate ${mono ? 'font-mono text-xs' : ''}`} title={v} data-selectable>
        {v}
      </dd>
    </>
  );
}
