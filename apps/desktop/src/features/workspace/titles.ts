import type { PaneSpec } from '@jafari-terminal/shared-types';

import { useProfiles } from '../../stores/profiles';
import { sessionTitle, useSessions } from '../../stores/sessions';
import type { LayoutState, Pane, SftpTab, TabState } from './layout';

export function specLabel(spec: PaneSpec): string {
  if (spec.type === 'local') return spec.shellId ?? 'Терминал';
  const p = useProfiles.getState().profiles.find((x) => x.id === spec.profileId);
  return p ? p.name : 'SSH (профиль удалён)';
}

export function paneTitle(pane: Pane | undefined): string {
  if (!pane) return '';
  return sessionTitle(pane.sessionId) ?? specLabel(pane.spec);
}

/** «SFTP: <profile>» — the profile's current name, else the session's. */
export function sftpTitle(tab: SftpTab): string {
  const session = tab.sessionId ? useSessions.getState().sessions[tab.sessionId] : undefined;
  const known = useProfiles.getState().profiles.some((p) => p.id === tab.profileId);
  const name =
    !known && session?.kind.type === 'ssh'
      ? session.kind.profileName
      : specLabel({ type: 'ssh', profileId: tab.profileId });
  return `SFTP: ${name}`;
}

export function tabTitle(layout: LayoutState, tab: TabState): string {
  if (tab.title) return tab.title;
  return tab.kind === 'sftp' ? sftpTitle(tab) : paneTitle(layout.panes[tab.activePane]);
}
