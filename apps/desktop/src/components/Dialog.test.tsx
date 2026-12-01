import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Dialog } from './Dialog';

describe('Dialog', () => {
  it('closes on Escape even without a cancel event (WebKitGTK)', () => {
    const onClose = vi.fn();
    render(
      <Dialog open title="T" onClose={onClose}>
        <input aria-label="field" />
      </Dialog>,
    );
    fireEvent.keyDown(screen.getByLabelText('field'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('puts focus into the first field, not the close button', () => {
    render(
      <Dialog open title="T" onClose={() => {}}>
        <input aria-label="first" />
        <input aria-label="second" />
      </Dialog>,
    );
    expect(screen.getByLabelText('first')).toHaveFocus();
  });

  it('closes from its close button and is named by its title', () => {
    const onClose = vi.fn();
    render(
      <Dialog open title="Новая группа" onClose={onClose}>
        body
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Новая группа' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
