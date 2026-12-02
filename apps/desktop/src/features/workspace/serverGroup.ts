import type { ConnectionGroup } from '@jafari-terminal/shared-types';

import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';

/**
 * The server group behind a tab or a terminal: its colour marks the active
 * tab (2 px stripe) and a Production group frames the terminal in red
 * (ADR-0020). A group is «Production» by its name — there is no separate
 * flag on groups: «Production», «prod», «Прод», «Продакшн»…
 */

/**
 * A whole word (digits may follow: «prod2», «prod-eu»), so «Products»,
 * «Продажи», «Продукт» or «reproduce» are not Production.
 */
const PRODUCTION =
  /(^|[^a-zа-яё])(prod|production|прод|продакшн|продакшен|боевой|боевые)(?=$|[^a-zа-яё])/i;

export function isProductionGroup(
  group: Pick<ConnectionGroup, 'name'> | null | undefined,
): boolean {
  return !!group && PRODUCTION.test(group.name.trim());
}

/** The group of profile `profileId`, or null. */
export function useProfileGroup(profileId: string | null | undefined): ConnectionGroup | null {
  const groupId = useProfiles((s) =>
    profileId ? (s.profiles.find((p) => p.id === profileId)?.groupId ?? null) : null,
  );
  return useGroups((s) => (groupId ? (s.groups.find((g) => g.id === groupId) ?? null) : null));
}

/** The group of the server SSH session `sessionId` is connected to, or null. */
export function useSessionGroup(sessionId: string | null | undefined): ConnectionGroup | null {
  const profileId = useSessions((s) => {
    const kind = sessionId ? s.sessions[sessionId]?.kind : undefined;
    return kind?.type === 'ssh' ? kind.profileId : null;
  });
  return useProfileGroup(profileId);
}
