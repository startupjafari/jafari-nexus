import { fireEvent, render, screen } from '@testing-library/react';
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

  it('syncs state when the platform closes the dialog by itself', () => {
    const onClose = vi.fn();
    render(
      <Dialog open title="T" onClose={onClose}>
        body
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'T' });
    fireEvent(dialog, new Event('close'));
    expect(onClose).toHaveBeenCalled();
  });
});
