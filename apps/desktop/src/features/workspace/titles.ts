import type { PaneSpec } from '@jafari-nexus/shared-types';

import { useProfiles } from '../../stores/profiles';
import { sessionTitle } from '../../stores/sessions';
import type { LayoutState, Pane, TabState } from './layout';

export function specLabel(spec: PaneSpec): string {
  if (spec.type === 'local') return spec.shellId ?? 'Терминал';
  const p = useProfiles.getState().profiles.find((x) => x.id === spec.profileId);
  return p ? p.name : 'SSH (профиль удалён)';
}

export function paneTitle(pane: Pane | undefined): string {
  if (!pane) return '';
  return sessionTitle(pane.sessionId) ?? specLabel(pane.spec);
}

export function tabTitle(layout: LayoutState, tab: TabState): string {
  return tab.title ?? paneTitle(layout.panes[tab.activePane]);
}
