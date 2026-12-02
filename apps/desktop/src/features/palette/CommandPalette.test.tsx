import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setOsForTesting } from '../../app/platform';
import { EMPTY } from '../workspace/layout';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { useUi } from '../../stores/ui';
import { installFakeCore } from '../../test/fakeCore';
import { ACTIONS } from '../../app/shortcuts';
import { actionsByGroup, CommandPalette } from './CommandPalette';
import { openPalette, usePaletteMode } from './mode';

describe('command palette', () => {
  afterEach(() => setOsForTesting(null));
  beforeEach(() => {
    useLayout.setState({ layout: EMPTY, starting: {}, restored: false });
    useSessions.setState({ sessions: {}, remoteTitles: {} });
    useUi.setState({ view: 'terminals', palette: false });
    useProfiles.setState({
      profiles: [
        { id: 'p1', name: 'prod-web', host: 'web.example', port: 22, username: 'deploy' } as never,
      ],
    });
  });

  it('finds an action by fuzzy text, shows its shortcut and runs it with Enter', async () => {
    const core = installFakeCore();
    render(<CommandPalette />);
    useUi.getState().setPalette(true);
    const input = await screen.findByRole('combobox', { name: 'Палитра команд' });
    const user = userEvent.setup();
    await user.type(input, 'настр');
    const [first] = screen.getAllByRole('option');
    expect(first).toHaveTextContent('Настройки');
    expect(first).toHaveTextContent('Ctrl+,');
    await user.keyboard('{Enter}');
    // Settings open in their own window; the main window stays where it was.
    await waitFor(() =>
      expect(core.calls.find((c) => c.cmd === 'app_open_window')?.args).toMatchObject({
        kind: 'settings',
      }),
    );
    expect(useUi.getState().view).toBe('terminals');
    expect(useUi.getState().palette).toBe(false);
  });

  it('with no query, each group has one heading (groups spread over the registry come together)', async () => {
    installFakeCore();
    render(<CommandPalette />);
    useUi.getState().setPalette(true);
    const list = await screen.findByRole('listbox', { name: 'Палитра команд' });
    const headings = [...list.querySelectorAll('p[role="presentation"]')].map((p) => p.textContent);
    expect(headings.length).toBeGreaterThan(3);
    expect(new Set(headings).size).toBe(headings.length);
    // Inside a group the registry's order stays.
    const grouped = actionsByGroup(ACTIONS).map((a) => a.id);
    expect(grouped.indexOf('newTerminal')).toBeLessThan(grouped.indexOf('home'));
    expect(grouped.filter((id) => id.startsWith('gotoTab.'))).toEqual(
      ACTIONS.filter((a) => a.id.startsWith('gotoTab.')).map((a) => a.id),
    );
  });

  it('connects to a server and lists recent connections first', async () => {
    const core = installFakeCore();
    core.setHistory([
      {
        id: 'h1',
        profileId: 'p1',
        profileName: 'prod-web',
        host: 'web.example',
        port: 22,
        username: 'deploy',
        startedAt: 1,
        endedAt: 2,
        status: 'disconnected',
        errorCode: null,
      },
    ]);
    render(<CommandPalette />);
    useUi.getState().setPalette(true);
    await waitFor(() =>
      expect(screen.getAllByRole('option')[0]).toHaveTextContent('Недавнее: prod-web'),
    );
    const user = userEvent.setup();
    await user.type(screen.getByRole('combobox'), 'подкл prod');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'session_open_ssh')).toBe(true));
    expect(core.calls.find((c) => c.cmd === 'session_open_ssh')?.args).toMatchObject({
      profileId: 'p1',
    });
  });

  it('finds actions by English keywords too', async () => {
    installFakeCore();
    render(<CommandPalette />);
    useUi.getState().setPalette(true);
    const user = userEvent.setup();
    await user.type(await screen.findByRole('combobox'), 'broadcast');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Broadcast');
  });

  it('arrow keys move the selection; Esc closes', async () => {
    installFakeCore();
    render(<CommandPalette />);
    useUi.getState().setPalette(true);
    const input = await screen.findByRole('combobox');
    const user = userEvent.setup();
    await user.type(input, 'вкладк');
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Escape}');
    expect(useUi.getState().palette).toBe(false);
  });

  it('File → Подключиться… lists only servers, then the palette is whole again', async () => {
    installFakeCore();
    render(<CommandPalette />);
    openPalette('connect');
    const input = await screen.findByRole('combobox', { name: 'Подключиться к серверу' });
    expect(input).toHaveAttribute('placeholder', 'Сервер: имя, хост или пользователь…');
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Подключиться: prod-webdeploy@web.example']);
    const user = userEvent.setup();
    await user.keyboard('{Escape}');
    expect(useUi.getState().palette).toBe(false);
    expect(usePaletteMode.getState().mode).toBe('all');
    openPalette();
    expect(await screen.findByRole('combobox', { name: 'Палитра команд' })).toBeInTheDocument();
  });

  it('shows macOS chords on a Mac', async () => {
    setOsForTesting('macos');
    installFakeCore();
    render(<CommandPalette />);
    useUi.getState().setPalette(true);
    const user = userEvent.setup();
    await user.type(await screen.findByRole('combobox'), 'новый терм');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('⌘T');
    expect(screen.getByText(/⌘↩ — сниппет сразу выполнить/)).toBeInTheDocument();
  });
});
