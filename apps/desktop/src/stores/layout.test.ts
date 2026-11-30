import { beforeEach, describe, expect, it } from 'vitest';

import { EMPTY, activePane, leaves, toWorkspaceLayout } from '../features/workspace/layout';
import { installFakeCore } from '../test/fakeCore';
import { restoreLastSession, useLayout } from './layout';
import { useSessions } from './sessions';

describe('layout store with the core', () => {
  beforeEach(() => {
    useLayout.setState({ layout: EMPTY, starting: {}, restored: false });
    useSessions.setState({ sessions: {}, remoteTitles: {} });
  });

  it('opens a tab, splits it and closes panes with their sessions', async () => {
    const core = installFakeCore();
    await useLayout.getState().newTab({ type: 'local', shellId: null });
    await useLayout.getState().split('row');
    const { layout } = useLayout.getState();
    expect(layout.tabs).toHaveLength(1);
    const ids = leaves(layout.tabs[0]!.root);
    expect(ids).toHaveLength(2);
    expect(ids.every((id) => layout.panes[id]!.sessionId)).toBe(true);
    expect(core.calls.filter((c) => c.cmd === 'session_open_local')).toHaveLength(2);

    await useLayout.getState().closePane(ids[1]!);
    expect(core.calls.filter((c) => c.cmd === 'session_close')).toHaveLength(1);
    expect(leaves(useLayout.getState().layout.tabs[0]!.root)).toEqual([ids[0]]);
  });

  it('restores the autosave: local panes start, SSH panes wait for the user', async () => {
    const core = installFakeCore();
    core.setAutosave({
      version: 1,
      activeTab: 0,
      tabs: [
        {
          title: 'Работа',
          color: null,
          pinned: true,
          activePane: 0,
          root: {
            type: 'split',
            direction: 'row',
            sizes: [0.5, 0.5],
            children: [
              { type: 'leaf', spec: { type: 'local', shellId: null } },
              { type: 'leaf', spec: { type: 'ssh', profileId: 'p1' } },
            ],
          },
        },
      ],
    });
    await restoreLastSession(true);
    const { layout, restored } = useLayout.getState();
    expect(restored).toBe(true);
    const panes = Object.values(layout.panes);
    expect(panes.find((p) => p.spec.type === 'local')?.sessionId).toBeTruthy();
    expect(panes.find((p) => p.spec.type === 'ssh')?.sessionId).toBeNull();
    expect(core.calls.some((c) => c.cmd === 'session_open_ssh')).toBe(false);
    expect(layout.tabs[0]).toMatchObject({ title: 'Работа', pinned: true });
    expect(activePane(layout)?.spec.type).toBe('local');
    // Saved layout matches what was restored (no live ids inside).
    expect(toWorkspaceLayout(layout).tabs[0]!.root).toMatchObject({
      type: 'split',
      sizes: [0.5, 0.5],
    });
  });

  it('does not restore when the setting is off', async () => {
    const core = installFakeCore();
    core.setAutosave({ version: 1, activeTab: 0, tabs: [] });
    await restoreLastSession(false);
    expect(core.calls.some((c) => c.cmd === 'workspace_autosave_get')).toBe(false);
    expect(useLayout.getState().restored).toBe(true);
  });
});
