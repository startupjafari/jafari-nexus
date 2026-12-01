import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { EMPTY } from '../workspace/layout';
import { routeInput, useBroadcast } from '../../stores/broadcast';
import { useLayout } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { installFakeCore } from '../../test/fakeCore';
import { getTerm, setInputRouter } from '../terminal/registry';
import { BroadcastBar, BroadcastDialog } from './Broadcast';

describe('broadcast mode', () => {
  beforeEach(() => {
    useLayout.setState({ layout: EMPTY, starting: {}, restored: false });
    useSessions.setState({ sessions: {}, remoteTitles: {} });
    useBroadcast.setState({ ids: [], picking: false });
    setInputRouter(routeInput);
  });

  it('is off by default and needs an explicit choice of at least two sessions', async () => {
    installFakeCore();
    for (let i = 0; i < 3; i++) await useLayout.getState().newTab({ type: 'local', shellId: null });
    expect(useBroadcast.getState().ids).toEqual([]);
    render(
      <>
        <BroadcastBar />
        <BroadcastDialog />
      </>,
    );
    expect(screen.queryByRole('status', { name: 'Broadcast включён' })).toBeNull();
    useBroadcast.getState().setPicking(true);
    const dialog = await screen.findByRole('dialog');
    const user = userEvent.setup();
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    expect(boxes.every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    await user.click(boxes[0]!);
    expect(within(dialog).getByRole('button', { name: 'Включить для 1' })).toBeDisabled();
    await user.click(boxes[1]!);
    await user.click(within(dialog).getByRole('button', { name: 'Включить для 2' }));
    expect(await screen.findByRole('status', { name: 'Broadcast включён' })).toHaveTextContent(
      '2 сесс.',
    );
    expect(useBroadcast.getState().ids).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Выключить' }));
    expect(useBroadcast.getState().ids).toEqual([]);
  });

  it('sends typed input to every member and nothing to others', async () => {
    const core = installFakeCore();
    for (let i = 0; i < 3; i++) await useLayout.getState().newTab({ type: 'local', shellId: null });
    const [a, b, c] = Object.keys(useSessions.getState().sessions);
    useBroadcast.getState().enable([a!, b!]);
    getTerm(a!)!.input.push('uptime\r');
    await waitFor(() => expect(core.calls.some((x) => x.cmd === 'session_broadcast')).toBe(true));
    expect(core.calls.find((x) => x.cmd === 'session_broadcast')?.args).toEqual({
      ids: [a, b],
      data: 'uptime\r',
    });
    // Not a member: only its own session.
    getTerm(c!)!.input.push('ls\r');
    await waitFor(() =>
      expect(core.calls.find((x) => x.cmd === 'session_write')?.args).toMatchObject({
        id: c,
        data: 'ls\r',
      }),
    );
    // Binary (mouse) input never fans out.
    getTerm(a!)!.input.push('\x1b[M !!', true);
    await waitFor(() =>
      expect(core.calls.filter((x) => x.cmd === 'session_write')).toHaveLength(2),
    );
    expect(core.calls.filter((x) => x.cmd === 'session_broadcast')).toHaveLength(1);
  });

  it('turns itself off when fewer than two members remain', () => {
    useBroadcast.getState().enable(['x', 'y']);
    useBroadcast.getState().drop('x');
    expect(useBroadcast.getState().ids).toEqual([]);
  });
});
