import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { SettingsPane } from '../features/settings/panes';
import { useSettings } from '../stores/settings';
import { installFakeCore } from '../test/fakeCore';
import { SYSTEM_ACCENT_LABEL, systemAccentHint } from './accent';

describe('«Акцентный цвет системы» in Settings → Вид', () => {
  afterEach(() => useSettings.setState({ settings: null }));

  it('is off by default and saves at once', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    const { rerender } = render(
      <SettingsPane id="appearance" settings={useSettings.getState().settings!} />,
    );
    const toggle = screen.getByRole('switch', { name: SYSTEM_ACCENT_LABEL });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(core.settings().useSystemAccent).toBe(true));
    rerender(<SettingsPane id="appearance" settings={useSettings.getState().settings!} />);
    expect(screen.getByRole('switch', { name: SYSTEM_ACCENT_LABEL })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('says where the colour comes from on each OS', () => {
    expect(systemAccentHint('macos')).toContain(
      'На macOS при выборе «Разноцветный» используется фирменный синий',
    );
    expect(systemAccentHint('windows')).toContain('Персонализация');
    expect(systemAccentHint('linux')).toContain('GNOME 47');
  });
});
