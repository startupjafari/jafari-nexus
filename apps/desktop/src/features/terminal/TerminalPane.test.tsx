import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getTerm, mountTerm, unmountTerm, type TermHandle } from './registry';
import { TerminalPane } from './TerminalPane';

vi.mock('./registry', () => ({ getTerm: vi.fn(), mountTerm: vi.fn(), unmountTerm: vi.fn() }));

/** A ResizeObserver the test drives (jsdom has no layout). */
const observers: { cb: ResizeObserverCallback; targets: Element[]; connected: boolean }[] = [];
class FakeObserver {
  private readonly entry: (typeof observers)[number];
  constructor(cb: ResizeObserverCallback) {
    this.entry = { cb, targets: [], connected: true };
    observers.push(this.entry);
  }
  observe(el: Element) {
    this.entry.targets.push(el);
  }
  unobserve() {}
  disconnect() {
    this.entry.connected = false;
  }
}

afterEach(() => {
  observers.length = 0;
  vi.unstubAllGlobals();
  vi.mocked(getTerm).mockReset();
  vi.mocked(mountTerm).mockReset();
  vi.mocked(unmountTerm).mockReset();
});

describe('TerminalPane', () => {
  it('fits on mount and on every pane resize, and lets go on unmount', () => {
    vi.stubGlobal('ResizeObserver', FakeObserver);
    const fit = vi.fn(() => null);
    const handle = { fit, term: { focus: vi.fn() } } as unknown as TermHandle;
    vi.mocked(getTerm).mockReturnValue(handle);

    const { unmount, getByTestId } = render(<TerminalPane sessionId="s1" focused />);
    const container = getByTestId('terminal-s1');
    expect(mountTerm).toHaveBeenCalledWith(handle, container);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(observers).toHaveLength(1);
    expect(observers[0]!.targets).toEqual([container]);

    // Window, sidebar or splitter resize; a hidden tab or view shown again.
    observers[0]!.cb([], observers[0] as unknown as ResizeObserver);
    observers[0]!.cb([], observers[0] as unknown as ResizeObserver);
    expect(fit).toHaveBeenCalledTimes(3);

    unmount();
    expect(observers[0]!.connected).toBe(false);
    expect(unmountTerm).toHaveBeenCalledWith(handle);
  });
});
