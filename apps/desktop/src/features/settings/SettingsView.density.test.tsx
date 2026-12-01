import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { AppShell } from '../../layouts/AppShell';
import { useSettings } from '../../stores/settings';
import { installFakeCore } from '../../test/fakeCore';
import { SettingsView } from './SettingsView';

describe('settings: interface density', () => {
  afterEach(() => {
    delete document.documentElement.dataset.density;
    localStorage.clear();
  });

  it('is compact by default and switches to comfortable on <html>', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    render(
      <AppShell>
        <SettingsView />
      </AppShell>,
    );
    const group = screen.getByRole('radiogroup', { name: 'Плотность интерфейса' });
    expect(screen.getByRole('radio', { name: 'Компактная' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(group).toBeInTheDocument();
    expect(document.documentElement.dataset.density).toBe('compact');

    await userEvent.setup().click(screen.getByRole('radio', { name: 'Обычная' }));
    await waitFor(() => expect(core.settings().uiDensity).toBe('comfortable'));
    expect(screen.getByRole('radio', { name: 'Обычная' })).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.dataset.density).toBe('comfortable');
    // Remembered for the next start (applied before the settings arrive).
    expect(localStorage.getItem('nexus.uiDensity')).toBe('comfortable');
  });
});
