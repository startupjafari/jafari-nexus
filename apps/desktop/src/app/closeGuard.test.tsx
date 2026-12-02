import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { emit, listen } from '@tauri-apps/api/event';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { Settings } from '@jafari-terminal/shared-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSettings } from '../stores/settings';
import { CloseConfirm } from './CloseConfirm';
import {
  CLOSE_ACK_EVENT,
  CLOSE_REQUESTED_EVENT,
  closeQuestion,
  requestQuit,
  startCloseGuard,
  useCloseQuestion,
} from './closeGuard';
import { setOsForTesting } from './platform';

/** The shell side: records window and settings calls; events are mocked. */
function fakeShell(confirmCloseWithSessions = true, label = 'main', states: string[] = []) {
  const calls: { cmd: string; args: unknown }[] = [];
  mockWindows(label);
  mockIPC(
    (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'settings_save') return (args as { settings: Settings }).settings;
      if (cmd === 'sessions_list') return states.map((state, i) => ({ id: `s${i}`, state }));
      return null;
    },
    { shouldMockEvents: true },
  );
  useSettings.setState({ settings: { confirmCloseWithSessions } as Settings });
  return { calls, destroyed: () => calls.some((c) => c.cmd === 'plugin:window|destroy') };
}

/** The shell asks to close with `sessions` live; resolves once delivered. */
async function requestClose(sessions: number) {
  await act(async () => {
    await emit(CLOSE_REQUESTED_EVENT, { sessions });
  });
}

describe('close confirmation', () => {
  let stop: () => void = () => {};
  beforeEach(() => useCloseQuestion.setState({ open: false, sessions: 0, mode: 'window' }));
  afterEach(() => {
    stop();
    setOsForTesting(null);
  });

  it('words the question for the count', () => {
    expect(closeQuestion(1)).toBe('Закрыть 1 активную сессию?');
    expect(closeQuestion(3)).toBe('Закрыть 3 активные сессии?');
    expect(closeQuestion(5)).toBe('Закрыть 5 активных сессий?');
    expect(closeQuestion(11)).toBe('Закрыть 11 активных сессий?');
    expect(closeQuestion(12)).toBe('Закрыть 12 активных сессий?');
    expect(closeQuestion(21)).toBe('Закрыть 21 активную сессию?');
    expect(closeQuestion(22)).toBe('Закрыть 22 активные сессии?');
  });

  it('acknowledges the request at once and asks', async () => {
    const shell = fakeShell();
    let acks = 0;
    await listen(CLOSE_ACK_EVENT, () => acks++);
    stop = startCloseGuard();
    render(<CloseConfirm />);
    await requestClose(3);
    expect(acks).toBe(1);
    expect(screen.getByRole('dialog', { name: 'Закрыть 3 активные сессии?' })).toBeVisible();
    expect(shell.destroyed()).toBe(false);
  });

  it('closes the window on «Закрыть»', async () => {
    const shell = fakeShell();
    stop = startCloseGuard();
    render(<CloseConfirm />);
    await requestClose(2);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Закрыть окно' })).toHaveFocus();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть окно' }));
    });
    expect(shell.destroyed()).toBe(true);
    expect(shell.calls.some((c) => c.cmd === 'settings_save')).toBe(false);
  });

  it('keeps the window on «Отмена»', async () => {
    const shell = fakeShell();
    stop = startCloseGuard();
    render(<CloseConfirm />);
    await requestClose(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    });
    expect(useCloseQuestion.getState().open).toBe(false);
    expect(shell.destroyed()).toBe(false);
  });

  it('remembers «Больше не спрашивать» before closing', async () => {
    const shell = fakeShell();
    stop = startCloseGuard();
    render(<CloseConfirm />);
    await requestClose(2);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Больше не спрашивать' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть окно' }));
    });
    const save = shell.calls.findIndex((c) => c.cmd === 'settings_save');
    const destroy = shell.calls.findIndex((c) => c.cmd === 'plugin:window|destroy');
    expect(save).toBeGreaterThanOrEqual(0);
    expect(
      (shell.calls[save]!.args as { settings: Settings }).settings.confirmCloseWithSessions,
    ).toBe(false);
    expect(destroy).toBeGreaterThan(save);
  });

  it('closes without asking once the question is turned off', async () => {
    const shell = fakeShell(false);
    stop = startCloseGuard();
    render(<CloseConfirm />);
    await requestClose(4);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(shell.destroyed()).toBe(true);
  });

  it('orders the buttons the way the OS does', async () => {
    fakeShell();
    stop = startCloseGuard();
    // The two answers, in DOM order (the dialog's ✕ is not one of them).
    const names = () =>
      within(screen.getByRole('dialog'))
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label') ?? b.textContent)
        .filter((t) => t === 'Закрыть окно' || t === 'Отмена');

    setOsForTesting('windows');
    const { unmount } = render(<CloseConfirm />);
    await requestClose(2);
    expect(names()).toEqual(['Закрыть окно', 'Отмена']);
    unmount();

    setOsForTesting('macos');
    render(<CloseConfirm />);
    expect(names()).toEqual(['Отмена', 'Закрыть окно']);
  });

  it('with several windows, each answers only its own request', async () => {
    const shell = fakeShell(true, 'main-2');
    const acks: unknown[] = [];
    await listen(CLOSE_ACK_EVENT, (e) => acks.push(e.payload));
    stop = startCloseGuard();
    render(<CloseConfirm />);
    // The mock delivers every event to every listener; the label decides.
    await act(async () => {
      await emit(CLOSE_REQUESTED_EVENT, { sessions: 4, label: 'main' });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(acks).toEqual([]);
    await act(async () => {
      await emit(CLOSE_REQUESTED_EVENT, { sessions: 1, label: 'main-2' });
    });
    expect(acks).toEqual([{ label: 'main-2' }]);
    expect(screen.getByRole('dialog', { name: 'Закрыть 1 активную сессию?' })).toBeVisible();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть окно' }));
    });
    expect(shell.destroyed()).toBe(true);
    expect(shell.calls.some((c) => c.cmd === 'app_quit')).toBe(false);
  });

  it('«Выход» asks once for every window, then quits the app', async () => {
    const shell = fakeShell(true, 'main', ['connected', 'disconnected', 'reconnecting', 'error']);
    render(<CloseConfirm />);
    await act(async () => {
      await requestQuit();
    });
    const dialog = screen.getByRole('dialog', { name: 'Закрыть 2 активные сессии?' });
    expect(within(dialog).getByText(/во всех окнах/)).toBeVisible();
    expect(shell.calls.some((c) => c.cmd === 'app_quit')).toBe(false);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Завершить Jafari Terminal' }));
    });
    expect(shell.calls.find((c) => c.cmd === 'app_quit')?.args).toEqual({ confirmed: true });
    // Quitting is not closing this one window.
    expect(shell.destroyed()).toBe(false);
  });

  it('quits at once with nothing live or with the question turned off', async () => {
    let shell = fakeShell(true, 'main', ['disconnected']);
    await requestQuit();
    expect(shell.calls.map((c) => c.cmd)).toEqual(['sessions_list', 'app_quit']);
    shell = fakeShell(false, 'main', ['connected']);
    await requestQuit();
    expect(shell.calls.map((c) => c.cmd)).toEqual(['sessions_list', 'app_quit']);
    expect(useCloseQuestion.getState().open).toBe(false);
  });
});
