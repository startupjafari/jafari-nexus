import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useUi } from '../stores/ui';
import { AppShell, viewForShortcut } from './AppShell';

describe('AppShell navigation', () => {
  beforeEach(() => useUi.setState({ view: 'connections' }));

  it('maps Alt+digit to sections and ignores other chords', () => {
    const k = (code: string, mods: Partial<KeyboardEvent> = {}) =>
      viewForShortcut({
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        code,
        ...mods,
      });
    expect(k('Digit1')).toBe('connections');
    expect(k('Digit2')).toBe('diagnostics');
    expect(k('Digit3')).toBe('settings');
    expect(k('Digit9')).toBeNull();
    expect(k('Digit1', { ctrlKey: true })).toBeNull();
    expect(k('KeyA')).toBeNull();
  });

  it('switches sections by keyboard and marks the current one', () => {
    render(<AppShell>content</AppShell>);
    fireEvent.keyDown(window, { key: '3', code: 'Digit3', altKey: true });
    expect(useUi.getState().view).toBe('settings');
    expect(screen.getByRole('button', { name: 'Настройки' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
