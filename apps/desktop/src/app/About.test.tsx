import { act, render, screen } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import type { AppInfo } from '@jafari-terminal/shared-types';
import { beforeEach, describe, expect, it } from 'vitest';

import { AboutDialog, LICENCE_NOTE, openAbout, useAbout, versionLine } from './About';

const INFO = {
  name: 'Jafari Terminal',
  version: '1.2.3',
  os: 'linux',
  arch: 'x86_64',
  debugBuild: false,
  portable: true,
} as AppInfo;

describe('About', () => {
  beforeEach(() => useAbout.setState({ open: false }));

  it('shows the name, version, platform and licence note', async () => {
    mockIPC((cmd) => (cmd === 'app_info' ? INFO : null));
    render(<AboutDialog />);
    act(() => openAbout());
    expect(await screen.findByRole('dialog', { name: 'О программе' })).toBeInTheDocument();
    expect(await screen.findByText(/Версия 1\.2\.3/)).toBeInTheDocument();
    expect(screen.getByText(/linux · x86_64 · Portable Mode/)).toBeInTheDocument();
    expect(screen.getByText(LICENCE_NOTE)).toBeInTheDocument();
  });

  it('writes one line for bug reports', () => {
    expect(versionLine(INFO)).toBe('Jafari Terminal 1.2.3 (linux x86_64, portable)');
    expect(versionLine({ ...INFO, portable: false, debugBuild: true })).toBe(
      'Jafari Terminal 1.2.3 (linux x86_64, debug)',
    );
  });
});
