/**
 * Drag and drop inside the window (Apple HIG «Drag and drop»: moves within the
 * same container; every drag has a menu alternative): servers onto a group in
 * the sidebar (from the sidebar or the servers table), groups onto groups to
 * reorder them. Own MIME types, so nothing else in the window — or another app —
 * mistakes the payload for text.
 */

export const SERVER_MIME = 'application/x-jafari-terminal-servers';
export const GROUP_MIME = 'application/x-jafari-terminal-group';

type DragData = Pick<DataTransfer, 'setData' | 'effectAllowed'>;
type DropData = Pick<DataTransfer, 'getData' | 'types'>;

/** Starts dragging servers (ids). */
export function startServerDrag(dt: DragData | null | undefined, ids: readonly string[]) {
  if (!dt || ids.length === 0) return;
  dt.setData(SERVER_MIME, JSON.stringify(ids));
  dt.effectAllowed = 'move';
}

/** Starts dragging a group (to reorder). */
export function startGroupDrag(dt: DragData | null | undefined, id: string) {
  if (!dt) return;
  dt.setData(GROUP_MIME, id);
  dt.effectAllowed = 'move';
}

/** What is being dragged: known from the types during `dragover`, data only on `drop`. */
export function dragKind(
  dt: Pick<DataTransfer, 'types'> | null | undefined,
): 'servers' | 'group' | null {
  const types = Array.from(dt?.types ?? []);
  if (types.includes(SERVER_MIME)) return 'servers';
  if (types.includes(GROUP_MIME)) return 'group';
  return null;
}

/** The dragged server ids (on `drop`). */
export function readServerDrag(dt: DropData | null | undefined): string[] {
  try {
    const ids: unknown = JSON.parse(dt?.getData(SERVER_MIME) || '[]');
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The dragged group id (on `drop`). */
export function readGroupDrag(dt: DropData | null | undefined): string | null {
  return dt?.getData(GROUP_MIME) || null;
}
