import { describe, expect, it } from 'vitest';

import { installFakeCore } from '../test/fakeCore';
import { useGroups } from './groups';

describe('groups store', () => {
  it('loads, creates and reorders through IPC', async () => {
    const core = installFakeCore([{ name: 'A' }, { name: 'B' }]);
    useGroups.setState({ groups: [], loaded: false });
    await useGroups.getState().load();
    expect(useGroups.getState().groups.map((g) => g.name)).toEqual(['A', 'B']);

    await useGroups
      .getState()
      .create({ name: 'C', color: '#ffffff', icon: 'star', description: '' });
    expect(useGroups.getState().groups.map((g) => g.name)).toEqual(['A', 'B', 'C']);

    const c = useGroups.getState().groups[2]!;
    await useGroups.getState().move(c.id, -1);
    expect(useGroups.getState().groups.map((g) => g.name)).toEqual(['A', 'C', 'B']);
    const reorder = core.calls.find((x) => x.cmd === 'groups_reorder');
    expect(reorder?.args).toEqual({ ids: ['g0', c.id, 'g1'] });
  });

  it('ignores moves past the edges', async () => {
    const core = installFakeCore([{ name: 'A' }, { name: 'B' }]);
    useGroups.setState({ groups: [], loaded: false });
    await useGroups.getState().load();
    await useGroups.getState().move('g0', -1);
    await useGroups.getState().move('g1', 1);
    expect(core.calls.some((x) => x.cmd === 'groups_reorder')).toBe(false);
  });

  it('surfaces typed errors', async () => {
    installFakeCore([{ name: 'Prod' }]);
    await expect(
      useGroups
        .getState()
        .create({ name: 'prod', color: '#000000', icon: 'server', description: '' }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });
});
