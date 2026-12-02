import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { describe, expect, it } from 'vitest';
import type { ProbeReport } from '@jafari-terminal/shared-types';

import { DiagnosticsWindow } from '../../windows/DiagnosticsWindow';
import { useProfiles } from '../../stores/profiles';
import { useUi } from '../../stores/ui';
import { ConnectionCheck, probeSteps } from './ConnectionCheck';
import { DiagnosticsContent, DiagnosticsView } from './DiagnosticsView';
import { ReportSection } from './ReportSection';

const base: ProbeReport = {
  host: 'srv.example',
  port: 22,
  addresses: ['192.0.2.10'],
  dnsMs: 1.2,
  connectedTo: '192.0.2.10:22',
  tcpMs: 3.4,
  banner: 'SSH-2.0-OpenSSH_9.7',
  handshakeMs: 12,
  hostKey: { algorithm: 'ssh-ed25519', publicKey: 'ssh-ed25519 AAAA', fingerprint: 'SHA256:abc' },
  verification: { verdict: 'trusted' },
  authMethods: ['publickey', 'password'],
  failure: null,
};

describe('probeSteps', () => {
  it('shows every stage of a successful probe', () => {
    const steps = probeSteps(base);
    expect(steps.map((s) => s.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(steps[0]!.text).toBe('192.0.2.10 · 1.2 мс');
    expect(steps[2]!.text).toBe('SSH-2.0-OpenSSH_9.7');
    expect(steps[4]!.text).toBe('publickey, password');
  });

  it('marks the failed stage and skips the rest', () => {
    const steps = probeSteps({
      ...base,
      verification: { verdict: 'unknown' },
      authMethods: null,
      failure: { stage: 'hostKey', code: 'ssh.hostkey_unknown', message: 'not trusted' },
    });
    expect(steps.map((s) => s.state)).toEqual(['ok', 'ok', 'ok', 'failed', 'skipped']);
    expect(steps[3]!.text).toContain('SHA256:abc');
    expect(steps[4]!.text).toBe('не проверялось');
  });

  it('a DNS failure skips everything after it', () => {
    const steps = probeSteps({
      ...base,
      addresses: [],
      failure: { stage: 'dns', code: 'ssh.dns', message: 'cannot resolve' },
    });
    expect(steps.map((s) => s.state)).toEqual([
      'failed',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
    ]);
    expect(steps[0]!.text).toMatch(/DNS/);
  });
});

describe('diagnostics UI', () => {
  it('probes the selected profile', async () => {
    useProfiles.setState({ profiles: [], loaded: false });
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'profiles_list')
        return [{ id: 'p1', name: 'prod', host: 'srv.example', port: 22, username: 'ops' }];
      if (cmd === 'profile_probe') return { profileId: 'p1', jump: null, target: base };
      throw new Error(`unexpected ${cmd}`);
    });
    render(<ConnectionCheck />);
    const select = await screen.findByLabelText('Сервер для проверки');
    await waitFor(() => expect(select).toHaveTextContent('prod — ops@srv.example:22'));
    await userEvent.click(screen.getByRole('button', { name: /Проверить/ }));
    const result = await screen.findByTestId('probe-result');
    expect(within(result).getByText('SSH-2.0-OpenSSH_9.7')).toBeInTheDocument();
    expect(calls.find((c) => c.cmd === 'profile_probe')?.args).toEqual({ id: 'p1' });
  });

  it('builds the report with masking on by default and exports it', async () => {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'diagnostic_report')
        return (args as { options: { mask: boolean } }).options.mask ? 'masked report' : 'plain';
      if (cmd === 'local_home') return '/home/u';
      if (cmd === 'diagnostic_report_export') return '/home/u/report.md';
      throw new Error(`unexpected ${cmd}`);
    });
    render(<ReportSection />);
    await userEvent.click(screen.getByRole('button', { name: /Сформировать/ }));
    expect(await screen.findByTestId('report-preview')).toHaveTextContent('masked report');
    // Unmasking rebuilds the preview: what is shown is what gets saved.
    await userEvent.click(screen.getByLabelText('Скрыть хосты и имена'));
    await waitFor(() => expect(screen.getByTestId('report-preview')).toHaveTextContent('plain'));
    await userEvent.click(screen.getByRole('button', { name: /Сохранить в файл/ }));
    const input = await screen.findByLabelText(/Папка назначения/);
    await waitFor(() => expect(input).toHaveValue('/home/u'));
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'diagnostic_report_export')?.args).toEqual({
        destDir: '/home/u',
        options: { mask: false },
      }),
    );
  });

  it('picks the destination folder with the native dialog', async () => {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'diagnostic_report') return 'masked report';
      if (cmd === 'local_home') return '/home/u';
      if (cmd === 'plugin:dialog|open') return '/home/u/support';
      if (cmd === 'diagnostic_report_export') return '/home/u/support/report.md';
      throw new Error(`unexpected ${cmd}`);
    });
    render(<ReportSection />);
    await userEvent.click(screen.getByRole('button', { name: /Сформировать/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Сохранить в файл/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Сохранить отчёт' });
    const input = within(dialog).getByLabelText(/Папка назначения/);
    await waitFor(() => expect(input).toHaveValue('/home/u'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(input).toHaveValue('/home/u/support'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toEqual({
      options: {
        title: 'Папка для отчёта диагностики',
        defaultPath: '/home/u',
        multiple: false,
        directory: true,
        canCreateDirectories: true,
      },
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'diagnostic_report_export')?.args).toEqual({
        destDir: '/home/u/support',
        options: { mask: true },
      }),
    );
  });
});

const INFO = {
  name: 'Jafari Terminal',
  version: '0.1.0',
  debugBuild: false,
  os: 'linux',
  arch: 'x86_64',
  sqliteVersion: '3.50',
  schemaVersion: 12,
  softwareGl: false,
  portable: false,
  database: '/home/u/.local/share/jafari-terminal/jafari-terminal.db',
  logDir: '/home/u/.local/share/jafari-terminal/logs',
};

describe('diagnostics window', () => {
  it('shows the build, the check and the report; IPC benchmarks only in dev builds', async () => {
    mockIPC((cmd) => {
      if (cmd === 'app_info') return INFO;
      if (cmd === 'profiles_list') return [];
      return null;
    });
    const { unmount } = render(<DiagnosticsContent benchmarks={false} />);
    expect(
      await screen.findByText('/home/u/.local/share/jafari-terminal/jafari-terminal.db'),
    ).toBeInTheDocument();
    expect(screen.getByText('Проверка подключения')).toBeInTheDocument();
    expect(screen.getByText('Отчёт диагностики')).toBeInTheDocument();
    expect(screen.queryByText('IPC: задержка команды')).toBeNull();
    unmount();
    render(<DiagnosticsContent benchmarks />);
    expect(await screen.findByText('IPC: задержка команды')).toBeInTheDocument();
    expect(screen.getByText('IPC: пропускная способность канала')).toBeInTheDocument();
  });

  it('is a window of its own: the settings theme, the content, toasts', async () => {
    const calls: string[] = [];
    mockIPC(
      (cmd) => {
        calls.push(cmd);
        if (cmd === 'app_info') return INFO;
        if (cmd === 'profiles_list') return [];
        if (cmd === 'settings_get') return { theme: 'light', uiDensity: 'comfortable' };
        return null;
      },
      { shouldMockEvents: true },
    );
    render(<DiagnosticsWindow />);
    expect(await screen.findByText('Приложение')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(document.documentElement.dataset.density).toBe('comfortable');
    expect(calls).toContain('settings_get');
    delete document.documentElement.dataset.density;
  });

  it('the former section opens the window instead', async () => {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      return null;
    });
    useUi.setState({ view: 'diagnostics' });
    render(<DiagnosticsView />);
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'app_open_window')?.args).toMatchObject({
        kind: 'diagnostics',
      }),
    );
    expect(useUi.getState().view).toBe('terminals');
  });
});
