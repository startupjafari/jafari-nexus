import { beforeEach, describe, expect, it } from 'vitest';

import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { installFakeCore } from '../test/fakeCore';
import { FONT_SIZE_DEFAULT, runAction, zoomedFontSize } from './actions';

describe('actions', () => {
  beforeEach(() => {
    useSettings.setState({ settings: null });
    useUi.setState({ view: 'terminals' });
  });

  it('clamps the terminal font size to what the core accepts', () => {
    expect(zoomedFontSize(13, 1)).toBe(14);
    expect(zoomedFontSize(13, -1)).toBe(12);
    expect(zoomedFontSize(32, 1)).toBe(32);
    expect(zoomedFontSize(8, -1)).toBe(8);
    expect(zoomedFontSize(20, 0)).toBe(FONT_SIZE_DEFAULT);
  });

  it('zooms the terminal font through the settings save path', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    const start = useSettings.getState().settings!.terminal.fontSize;
    // Two quick presses step twice, not once.
    await Promise.all([
      runAction({ type: 'fontZoom', delta: 1 }),
      runAction({ type: 'fontZoom', delta: 1 }),
    ]);
    expect(useSettings.getState().settings!.terminal.fontSize).toBe(start + 2);
    expect(core.settings().terminal.fontSize).toBe(start + 2);
    await runAction({ type: 'fontZoom', delta: 0 });
    expect(core.settings().terminal.fontSize).toBe(FONT_SIZE_DEFAULT);
  });

  it('opens settings', async () => {
    await runAction({ type: 'settings' });
    expect(useUi.getState().view).toBe('settings');
  });
});
