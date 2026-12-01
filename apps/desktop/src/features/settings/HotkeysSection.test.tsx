import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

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
});
