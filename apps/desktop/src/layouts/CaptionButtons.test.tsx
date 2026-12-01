import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { beforeEach, describe, expect, it } from 'vitest';

import { CaptionButtons } from './CaptionButtons';

const ACTIVE = { maximized: false, focused: true };

/** The window API calls the buttons make. */
function windowApi() {
  mockWindows('main');
  const calls: string[] = [];
  mockIPC((cmd) => {
    calls.push(cmd);
    return null;
  });
  return calls;
}

const names = () =>
  within(screen.getByRole('group', { name: 'Кнопки окна' }))
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label'));

describe('window buttons', () => {
  let calls: string[];
  beforeEach(() => {
    calls = windowApi();
  });

  it('Windows: minimize, maximize, close — 46 px, not Tab stops, through the window API', async () => {
    render(
      <CaptionButtons
        os="windows"
        controls={['minimize', 'maximize', 'close']}
        frame={ACTIVE}
        side="end"
      />,
    );
    expect(names()).toEqual(['Свернуть', 'Развернуть', 'Закрыть']);
    for (const b of screen.getAllByRole('button')) {
      expect(b).toHaveAttribute('tabindex', '-1');
      expect(b).toHaveAttribute('title', b.getAttribute('aria-label'));
      expect(b.className).toContain('w-[46px]');
      expect(b.querySelector('svg')).toHaveAttribute('width', '10');
    }
    expect(screen.getByRole('button', { name: 'Закрыть' }).className).toContain(
      'hover:bg-[#c42b1c]',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть' }));
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть' }));
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    await waitFor(() =>
      expect(calls).toEqual([
        'plugin:window|minimize',
        'plugin:window|toggle_maximize',
        'plugin:window|close',
      ]),
    );
  });

  it('Windows: «Свернуть в окно» when maximized; dimmed while the window is inactive', () => {
    const { rerender } = render(
      <CaptionButtons
        os="windows"
        controls={['minimize', 'maximize', 'close']}
        frame={{ maximized: true, focused: true }}
        side="end"
      />,
    );
    expect(names()).toEqual(['Свернуть', 'Свернуть в окно', 'Закрыть']);
    expect(screen.getByRole('button', { name: 'Свернуть' }).className).toContain(
      'text-foreground ',
    );
    rerender(
      <CaptionButtons
        os="windows"
        controls={['minimize', 'maximize', 'close']}
        frame={{ maximized: true, focused: false }}
        side="end"
      />,
    );
    for (const b of screen.getAllByRole('button'))
      expect(b.className).toContain('text-foreground/40');
  });

  it('a press keeps the focus where it was (the terminal)', () => {
    render(<CaptionButtons os="windows" controls={['close']} frame={ACTIVE} side="end" />);
    const close = screen.getByRole('button', { name: 'Закрыть' });
    const down = createEvent.mouseDown(close);
    fireEvent(close, down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('Linux: round Adwaita buttons in the order the desktop asks, on its side', async () => {
    render(
      <CaptionButtons
        os="linux"
        controls={['close', 'maximize', 'minimize']}
        frame={{ maximized: true, focused: false }}
        side="start"
      />,
    );
    expect(names()).toEqual(['Закрыть', 'Восстановить', 'Свернуть']);
    expect(screen.getByRole('group')).toHaveAttribute('data-side', 'start');
    const close = screen.getByRole('button', { name: 'Закрыть' });
    expect(close).toHaveAttribute('tabindex', '-1');
    const circle = close.querySelector('span')!;
    expect(circle.className).toContain('size-6');
    expect(circle.className).toContain('rounded-full');
    expect(circle.className).toContain('text-foreground/50');
    fireEvent.click(close);
    await waitFor(() => expect(calls).toEqual(['plugin:window|close']));
  });

  it('macOS draws none: the traffic lights are the system’s', () => {
    const { container } = render(
      <CaptionButtons
        os="macos"
        controls={['minimize', 'maximize', 'close']}
        frame={ACTIVE}
        side="end"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('an empty side draws nothing', () => {
    const { container } = render(
      <CaptionButtons os="linux" controls={[]} frame={ACTIVE} side="start" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
