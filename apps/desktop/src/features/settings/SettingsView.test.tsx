import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { useSettings } from '../../stores/settings';
import { installFakeCore } from '../../test/fakeCore';
import { SettingsView } from './SettingsView';

describe('settings: system notifications', () => {
  it('are on by default and can be turned off', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    render(<SettingsView />);
    const toggle = screen.getByRole('switch', { name: 'Системные уведомления' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(core.settings().systemNotifications).toBe(false));
    expect(screen.getByRole('switch', { name: 'Системные уведомления' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });
});
