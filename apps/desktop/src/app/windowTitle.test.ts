import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EMPTY, addTab, renameTab, type Pane } from '../features/workspace/layout';
import { useLayout } from '../stores/layout';
import { useSessions } from '../stores/sessions';
import { APP_NAME, activeTabTitle, startWindowTitle, windowTitle } from './windowTitle';

const pane = (id: string, sessionId: string | null = null): Pane => ({
  id,
  spec: { type: 'local', shellId: 'bash' },
  sessionId,
});

describe('window title', () => {
  beforeEach(() => {
    useLayout.setState({ layout: EMPTY });
    useSessions.setState({ sessions: {}, remoteTitles: {} });
  });

  it('is the tab alone on macOS and «tab — app» on Windows and Linux', () => {
    expect(windowTitle('prod-db-01', 'macos')).toBe('prod-db-01');
    expect(windowTitle('prod-db-01', 'windows')).toBe(`prod-db-01 — ${APP_NAME}`);
    expect(windowTitle('prod-db-01', 'linux')).toBe(`prod-db-01 — ${APP_NAME}`);
  });

  it('is the app name without a tab', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      expect(windowTitle(null, os)).toBe(APP_NAME);
      expect(windowTitle('   ', os)).toBe(APP_NAME);
    }
  });

  it('takes the active tab title as the TabBar shows it', () => {
    expect(activeTabTitle()).toBeNull();
    let layout = addTab(EMPTY, pane('p1', 's1'));
    useLayout.setState({ layout });
    expect(activeTabTitle()).toBe('bash');
    // The shell's own title (OSC 0/2) wins over the spec…
    useSessions.setState({ remoteTitles: { s1: 'user@prod-db-01: ~' } });
    expect(activeTabTitle()).toBe('user@prod-db-01: ~');
    // …and a name the user gave the tab wins over both.
    layout = renameTab(layout, layout.activeTab!, 'prod-db-01');
    useLayout.setState({ layout });
    expect(activeTabTitle()).toBe('prod-db-01');
  });

  it('follows tab switches, renames and shell titles, setting each title once', () => {
    const set = vi.fn(() => Promise.resolve());
    const stop = startWindowTitle(set);
    expect(set).toHaveBeenLastCalledWith(windowTitle(null));

    const first = addTab(EMPTY, pane('p1', 's1'));
    useLayout.setState({ layout: first });
    expect(set).toHaveBeenLastCalledWith(windowTitle('bash'));

    const second = addTab(first, pane('p2', 's2'));
    useLayout.setState({ layout: renameTab(second, second.activeTab!, 'prod-db-01') });
    expect(set).toHaveBeenLastCalledWith(windowTitle('prod-db-01'));

    // Back to the first tab, whose shell then sets its title.
    useLayout.setState({ layout: { ...useLayout.getState().layout, activeTab: first.activeTab } });
    expect(set).toHaveBeenLastCalledWith(windowTitle('bash'));
    useSessions.setState({ remoteTitles: { s1: 'vim notes.md' } });
    expect(set).toHaveBeenLastCalledWith(windowTitle('vim notes.md'));

    // Changes that do not touch the title do not call the window.
    const calls = set.mock.calls.length;
    useSessions.setState({ remoteTitles: { s1: 'vim notes.md', s2: 'top' } });
    expect(set).toHaveBeenCalledTimes(calls);

    stop();
    useLayout.setState({ layout: EMPTY });
    expect(set).toHaveBeenCalledTimes(calls);
  });
});
