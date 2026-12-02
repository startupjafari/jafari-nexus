import { useShallow } from 'zustand/react/shallow';

import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { useTunnels } from '../../stores/tunnels';

/**
 * The fleet at a glance — one definition for the Домой KPI cards and the
 * status bar summary («N онлайн · N сессий · N туннелей»):
 * - online: servers (profiles) with a connected SSH session now;
 * - sessions: connected sessions, local shells included;
 * - tunnels: running tunnels, of `tunnelsTotal` saved.
 */
export interface FleetSummary {
  servers: number;
  online: number;
  sessions: number;
  tunnels: number;
  tunnelsTotal: number;
}

/** Profile ids with a connected SSH session now. */
export function useOnlineProfiles(): Set<string> {
  const ids = useSessions(
    useShallow((s) =>
      Object.values(s.sessions)
        .filter((x) => x.state === 'connected' && x.kind.type === 'ssh')
        .map((x) => (x.kind.type === 'ssh' ? x.kind.profileId : ''))
        .sort(),
    ),
  );
  return new Set(ids);
}

export function useFleetSummary(): FleetSummary {
  const servers = useProfiles((s) => s.profiles.length);
  const online = useOnlineProfiles().size;
  const sessions = useSessions(
    (s) => Object.values(s.sessions).filter((x) => x.state === 'connected').length,
  );
  const tunnels = useTunnels(
    (s) => Object.values(s.statuses).filter((x) => x.state === 'running').length,
  );
  const tunnelsTotal = useTunnels((s) => s.tunnels.length);
  return { servers, online, sessions, tunnels, tunnelsTotal };
}

/** «1 сессия», «3 сессии», «5 сессий». */
export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
