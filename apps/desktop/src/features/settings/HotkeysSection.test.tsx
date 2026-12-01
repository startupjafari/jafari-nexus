import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setOsForTesting } from '../../app/platform';
import { useShortcuts } from '../shortcuts/store';
import { HotkeysSection } from './HotkeysSection';

function Harness({ onSave }: { onSave: (v: Record<string, string>) => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  return (
    <HotkeysSection
      value={v}
      onChange={(n) => {
        setV(n);
        onSave(n);
      }}
    />
  );
}

afterEach(() => setOsForTesting(null));

describe('hotkeys settings', () => {
  it('rebinds an action, refuses conflicts and shell keys, resets', async () => {
    const saved: Record<string, string>[] = [];
    render(<Harness onSave={(v) => saved.push(v)} />);
    const row = screen.getByRole('listitem', { name: 'Новый терминал' });
    expect(row).toHaveTextContent('Ctrl+Shift+T');
    const user = userEvent.setup();
    await user.click(within(row).getByRole('button', { name: 'Изменить' }));
    const capture = within(row).getByLabelText('Новое сочетание для «Новый терминал»');
    // Ctrl+K belongs to the shell.
    fireEvent.keyDown(capture, { code: 'KeyK', key: 'k', ctrlKey: true });
    expect(within(row).getByRole('alert')).toHaveTextContent('Ctrl+K');
    // Taken by "Закрыть панель".
    fireEvent.keyDown(capture, { code: 'KeyW', key: 'W', ctrlKey: true, shiftKey: true });
    expect(within(row).getByRole('alert')).toHaveTextContent('Закрыть панель');
    fireEvent.keyDown(capture, { code: 'KeyN', key: 'n', ctrlKey: true, altKey: true });
    expect(saved.at(-1)).toEqual({ newTerminal: 'Ctrl+Alt+N' });
    expect(row).toHaveTextContent('Ctrl+Alt+N');
    await user.click(
      within(row).getByRole('button', { name: 'Вернуть по умолчанию: Новый терминал' }),
    );
    expect(saved.at(-1)).toEqual({});
    await user.click(within(row).getByRole('button', { name: 'Убрать' }));
    expect(saved.at(-1)).toEqual({ newTerminal: 'none' });
    expect(row).toHaveTextContent('не назначено');
  });

  it('on macOS shows ⌘ chords and takes ⌘ when capturing', async () => {
    setOsForTesting('macos');
    const saved: Record<string, string>[] = [];
    render(<Harness onSave={(v) => saved.push(v)} />);
    const row = screen.getByRole('listitem', { name: 'Новый терминал' });
    expect(row).toHaveTextContent('⌘T');
    // Ctrl+Tab stays next to ⇧⌘].
    const next = screen.getByRole('listitem', { name: 'Следующая вкладка' });
    expect(next).toHaveTextContent('⇧⌘]');
    expect(next).toHaveTextContent('⌃⇥');
    const user = userEvent.setup();
    await user.click(within(row).getByRole('button', { name: 'Изменить' }));
    const capture = within(row).getByLabelText('Новое сочетание для «Новый терминал»');
    // ⌃K still belongs to the shell.
    fireEvent.keyDown(capture, { code: 'KeyK', key: 'k', ctrlKey: true });
    expect(within(row).getByRole('alert')).toHaveTextContent('⌃K');
    // macOS keeps ⌘Q.
    fireEvent.keyDown(capture, { code: 'KeyQ', key: 'q', metaKey: true });
    expect(within(row).getByRole('alert')).toHaveTextContent('macOS');
    // Taken by "Закрыть панель".
    fireEvent.keyDown(capture, { code: 'KeyW', key: 'w', metaKey: true });
    expect(within(row).getByRole('alert')).toHaveTextContent('⌘W уже занято: «Закрыть панель»');
    fireEvent.keyDown(capture, { code: 'KeyN', key: 'n', metaKey: true, shiftKey: true });
    expect(saved.at(-1)).toEqual({ newTerminal: 'Shift+Meta+N' });
    expect(row).toHaveTextContent('⇧⌘N');
  });

  it('comes into view with its first row focused when asked, once', () => {
    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
      this: Element,
    ) {
      scrolled.push(this);
    });
    try {
      // Asked before the section exists (Settings still loading).
      useShortcuts.setState({ revealHotkeys: true });
      const { container } = render(<HotkeysSection value={{}} onChange={() => {}} />);
      const anchor = container.querySelector('#hotkeys');
      expect(anchor).toHaveAttribute('data-section', 'hotkeys');
      expect(scrolled).toEqual([anchor]);
      expect(document.activeElement).toBe(container.querySelector('[data-rebind]'));
      expect(useShortcuts.getState().revealHotkeys).toBe(false);
      // Asked again while on screen.
      (document.activeElement as HTMLElement).blur();
      act(() => useShortcuts.setState({ revealHotkeys: true }));
      expect(scrolled).toEqual([anchor, anchor]);
      expect(document.activeElement).toBe(container.querySelector('[data-rebind]'));
    } finally {
      scroll.mockRestore();
    }
  });

  it('ignores a binding saved on another OS', () => {
    setOsForTesting('linux');
    render(<HotkeysSection value={{ newTerminal: 'Meta+N' }} onChange={() => {}} />);
    const row = screen.getByRole('listitem', { name: 'Новый терминал' });
    expect(row).toHaveTextContent('Ctrl+Shift+T');
    expect(
      within(row).getByRole('button', { name: 'Вернуть по умолчанию: Новый терминал' }),
    ).toBeDisabled();
  });
});
