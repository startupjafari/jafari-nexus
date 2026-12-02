import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

import {
  belowElement,
  openContextMenuFromKey,
  openContextMenuFromPointer,
  type CtxItem,
  type Point,
} from '../app/contextMenu';
import { isMac } from '../app/platform';
import { cn } from '../shared/lib/utils';
import { fitWidth } from './dataTable/measure';
import {
  inOrder,
  loadTableView,
  nextSort,
  ranged,
  saveTableView,
  sortRows,
  toggled,
  visibleWindow,
  type DataTableSort,
  type SortValue,
  type TableView,
} from './dataTable/model';

export type { DataTableSort, SortDirection } from './dataTable/model';

/**
 * A desktop data table (Apple HIG «Lists and tables», WAI-ARIA grid with row
 * selection): fixed-height rows rendered in a window, a sticky header that
 * sorts on click (again — reverses), columns resized by dragging header edges
 * (double-click an edge: fit the content), and the file-manager selection
 * model — click, Ctrl/⌘+click, Shift+click, arrows/Home/End/PageUp/PageDown
 * with Shift to extend, Ctrl/⌘+A, type-to-find.
 *
 * Roles: `grid` → `rowgroup` → `row` → `columnheader`/`gridcell`. The grid is
 * one Tab stop; the focused row is its `aria-activedescendant`. Widths, hidden
 * optional columns and the sort are remembered per `tableId`.
 *
 * Row height: `rowHeight`, else the `--table-row-height` token (styles/tokens.css:
 * a list row, `--h-md` — 32 px compact, 40 px comfortable; it follows
 * `data-density` on <html> live), else the scale's `--control-sm`, else 24 px
 * (jsdom). The header row is as tall as a body row.
 *
 * Type: body cells `text-body`, the header `text-caption` medium in the muted
 * tone, a column's own classes on top. An `end`-aligned column is a number
 * column: right-aligned with tabular figures, and its header lines up with it.
 * Focus: the grid is one Tab stop; its cursor row has a 1 px outline in the
 * focus colour, 2 px (the app's focus ring) when focus came from the keyboard.
 */
export interface DataTableColumn<T> {
  id: string;
  /** Header text; also the column's name in the header menu. */
  header: string;
  /** Default width, px. */
  width: number;
  /** Narrowest the user can drag it to; 40 px by default. */
  minWidth?: number;
  /** `end` — a number column: right-aligned, tabular figures (header too). */
  align?: 'start' | 'end' | 'center';
  /** Takes the free width until the user sizes it (one column, usually the name). */
  grow?: boolean;
  /** `false` — no drag handle on its right edge. */
  resizable?: boolean;
  /** The user may hide it from the header's context menu. */
  optional?: boolean;
  /** An optional column that starts hidden. */
  defaultHidden?: boolean;
  cell: (row: T) => ReactNode;
  /** Makes the column sortable; numbers compare as numbers, strings naturally. */
  sortValue?: (row: T) => SortValue;
  /** The first click sorts descending (dates, sizes: newest/largest first). */
  descFirst?: boolean;
  /** Extra classes for the column's body cells. */
  className?: string;
  /** Tooltip for a cell. */
  cellTitle?: (row: T) => string | undefined;
  /** The cell's text can be selected and copied. */
  selectable?: boolean;
}

/** What a row may carry from the consumer (drag and drop, test hooks). */
export type DataTableRowProps = Pick<
  HTMLAttributes<HTMLDivElement>,
  'draggable' | 'onDragStart' | 'onDragEnd' | 'className'
> & { [data: `data-${string}`]: string | undefined };

export interface DataTableProps<T> {
  /** Accessible name of the grid. */
  label: string;
  rows: readonly T[];
  /** Columns; keep the array (and its `sortValue`s) stable between renders. */
  columns: readonly DataTableColumn<T>[];
  getRowId: (row: T) => string;
  /** Remembers widths, hidden columns and the sort under this name. */
  tableId?: string;
  /** Row height, px; overrides the CSS variable. */
  rowHeight?: number;
  /** Alternating row backgrounds. */
  zebra?: boolean;
  /** The sort before the user picks one (and when nothing is remembered). */
  defaultSort?: DataTableSort | null;
  /** Ranks that always come first, in ascending order, whatever the sort (folders first). */
  sortGroup?: (row: T) => number;
  onSortChange?: (sort: DataTableSort) => void;
  /** Controlled selection (row ids). Leave out to let the table keep its own. */
  selected?: readonly string[];
  /** Controlled focused row (keyboard cursor). */
  focused?: string | null;
  /** New selection (in display order) and focused row. */
  onSelectionChange?: (selected: string[], focused: string | null) => void;
  /** Enter, double-click: the selected rows (or the focused one). */
  onActivate?: (rows: T[]) => void;
  /** Delete (⌘⌫ on macOS): the selected rows (or the focused one). */
  onDelete?: (rows: T[]) => void;
  /**
   * The native context menu for `rows`: the selection (right click on an
   * unselected row selects it first; Shift+F10 / Menu key use the selection
   * or the focused row) or `[]` for empty space. Built when it opens.
   */
  contextMenu?: (rows: T[]) => readonly CtxItem[];
  /** Runs before the table's own keys; `preventDefault()` to take a key. */
  onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  /** Text matched by type-to-find (the row's name). */
  typeahead?: (row: T) => string;
  rowProps?: (row: T) => DataTableRowProps;
  /** Shown under the header when there are no rows. */
  empty?: ReactNode;
  /** Rows rendered beyond each edge of the viewport. */
  overscan?: number;
  className?: string;
}

const DEFAULT_ROW_HEIGHT = 24;
/** The table-row token first (styles/tokens.css), then the density scale. */
const ROW_HEIGHT_VARS = ['--table-row-height', '--control-sm'];
const MIN_WIDTH = 40;
const MAX_FIT = 800;
/** Without layout (jsdom, a hidden tab) the viewport is unknown: assume a tall window. */
const FALLBACK_VIEWPORT = 600;
const TYPEAHEAD_MS = 700;
/** Focus arriving this soon after a press came from the mouse. */
const POINTER_FOCUS_MS = 400;
/** Interactive content of a cell: its own clicks are not the row's activation. */
const CONTROLS = 'button, a[href], input, select, textarea, [role="button"]';

function readRowHeight(el: Element): number | null {
  const style = getComputedStyle(el);
  for (const name of ROW_HEIGHT_VARS) {
    const v = parseFloat(style.getPropertyValue(name));
    if (Number.isFinite(v) && v >= 12) return v;
  }
  return null;
}

/** ⌘ on macOS, Ctrl elsewhere (Ctrl+click is the context menu on a Mac). */
const primary = (e: { ctrlKey: boolean; metaKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);

function initialView<T>(
  tableId: string | undefined,
  columns: readonly DataTableColumn<T>[],
  defaultSort: DataTableSort | null | undefined,
): TableView {
  const saved = loadTableView(tableId);
  return {
    widths: saved.widths ?? {},
    hidden: saved.hidden ?? columns.filter((c) => c.optional && c.defaultHidden).map((c) => c.id),
    sort: saved.sort !== undefined ? saved.sort : (defaultSort ?? null),
  };
}

export function DataTable<T>({
  label,
  rows,
  columns,
  getRowId,
  tableId,
  rowHeight,
  zebra = false,
  defaultSort,
  sortGroup,
  onSortChange,
  selected: selectedProp,
  focused: focusedProp,
  onSelectionChange,
  onActivate,
  onDelete,
  contextMenu,
  onKeyDown,
  typeahead,
  rowProps,
  empty,
  overscan = 6,
  className,
}: DataTableProps<T>) {
  const uid = useId();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // ---- Layout: viewport height and row height, re-read on resize and on
  // changes of <html> attributes (a density or theme switch).
  const [viewport, setViewport] = useState(0);
  const [cssRowHeight, setCssRowHeight] = useState<number | null>(null);
  const [firstRow, setFirstRow] = useState(0);
  const attach = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node;
    if (!node) return;
    const measure = () => {
      setViewport(node.clientHeight);
      setCssRowHeight(readRowHeight(node));
    };
    measure();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resize?.observe(node);
    const attrs = typeof MutationObserver === 'undefined' ? null : new MutationObserver(measure);
    attrs?.observe(document.documentElement, { attributes: true });
    return () => {
      resize?.disconnect();
      attrs?.disconnect();
      scrollRef.current = null;
    };
  }, []);
  const rh = rowHeight ?? cssRowHeight ?? DEFAULT_ROW_HEIGHT;

  // ---- View state: widths, hidden columns, sort (remembered per tableId).
  const [view, setView] = useState<TableView>(() => initialView(tableId, columns, defaultSort));
  const [resizing, setResizing] = useState<string | null>(null);
  const changed = useRef(false);
  const updateView = (fn: (v: TableView) => TableView) => {
    changed.current = true;
    setView(fn);
  };
  useEffect(() => {
    // Saved once a drag ends, not on every pointer move.
    if (tableId && changed.current && !resizing) saveTableView(tableId, view);
  }, [tableId, view, resizing]);

  const shown = useMemo(
    () => columns.filter((c) => !(c.optional && view.hidden.includes(c.id))),
    [columns, view.hidden],
  );
  const widthOf = (c: DataTableColumn<T>) => view.widths[c.id] ?? c.width;
  const grows = (c: DataTableColumn<T>) => !!c.grow && view.widths[c.id] === undefined;
  const total = shown.reduce((sum, c) => sum + widthOf(c), 0);
  const cellStyle = (c: DataTableColumn<T>): CSSProperties => ({
    flex: `${grows(c) ? 1 : 0} 0 ${widthOf(c)}px`,
    minWidth: 0,
  });

  // ---- Order.
  const sortColumn = view.sort
    ? columns.find((c) => c.id === view.sort?.column && c.sortValue)
    : undefined;
  const sortValue = sortColumn?.sortValue;
  const direction = view.sort?.direction ?? 'asc';
  const order = useMemo(
    () => sortRows(rows, sortValue, direction, sortGroup),
    [rows, sortValue, direction, sortGroup],
  );
  const ids = useMemo(() => order.map(getRowId), [order, getRowId]);
  const indexOf = useMemo(() => new Map(ids.map((id, i) => [id, i])), [ids]);
  const sortKey = sortColumn ? `${sortColumn.id}:${direction}` : '';

  // ---- Selection (controlled or own).
  const [ownSelected, setOwnSelected] = useState<string[]>([]);
  const [ownFocused, setOwnFocused] = useState<string | null>(null);
  const selected = selectedProp ?? ownSelected;
  const focused = focusedProp !== undefined ? focusedProp : ownFocused;
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const focusIndex = focused !== null ? (indexOf.get(focused) ?? -1) : -1;
  /** Where Shift ranges start: the last row clicked or moved to without Shift. */
  const anchor = useRef<string | null>(null);
  /** A row focused by the mouse is already on screen: no scrolling to it. */
  const noReveal = useRef<string | null>(null);
  const lastPointer = useRef(Number.NEGATIVE_INFINITY);
  const typed = useRef({ text: '', at: Number.NEGATIVE_INFINITY });
  const sortBlockedUntil = useRef(0);

  const commit = (
    next: string[],
    focus: string | null,
    how: { pointer?: boolean; keepAnchor?: boolean } = {},
  ) => {
    if (!how.keepAnchor) anchor.current = focus;
    if (how.pointer && focus !== focused) noReveal.current = focus;
    if (selectedProp === undefined) setOwnSelected(next);
    if (focusedProp === undefined) setOwnFocused(focus);
    onSelectionChange?.(next, focus);
  };

  const selectedRows = (): T[] => order.filter((row) => selectedSet.has(getRowId(row)));
  /** What Enter, Delete and the keyboard menu act on. */
  const actionRows = (): T[] => {
    const sel = selectedSet.size ? selectedRows() : [];
    if (sel.length) return sel;
    return focusIndex >= 0 ? [order[focusIndex]!] : [];
  };

  const selectOne = (i: number, pointer = false) => commit([ids[i]!], ids[i]!, { pointer });
  const toggleAt = (i: number, pointer = false) =>
    commit(toggled(ids, selectedSet, ids[i]!), ids[i]!, { pointer });
  const extendTo = (i: number, union: boolean, pointer = false) => {
    const known = anchor.current !== null ? indexOf.get(anchor.current) : undefined;
    const from = known ?? (focusIndex >= 0 ? focusIndex : i);
    anchor.current = ids[from]!;
    commit(ranged(ids, from, i, union ? selectedSet : undefined), ids[i]!, {
      pointer,
      keepAnchor: true,
    });
  };
  const focusOnly = (i: number) => commit(inOrder(ids, selectedSet), ids[i]!, { keepAnchor: true });

  // ---- Scrolling.
  const headerHeight = rh;
  /** Scrolls the table (not the page) so row `i` is fully below the header. */
  const revealIndex = (i: number) => {
    const el = scrollRef.current;
    if (!el || el.clientHeight === 0 || i < 0) return;
    const top = i * rh;
    const room = el.clientHeight - headerHeight;
    let to = el.scrollTop;
    if (top < to) to = top;
    else if (top + rh > to + room) to = top + rh - room;
    if (to !== el.scrollTop) {
      el.scrollTop = to;
      setFirstRow(Math.floor(el.scrollTop / rh));
    }
  };
  // Focus moved from outside (a new folder, a sort) or by keys: bring the row
  // into view, the page around the table included.
  useLayoutEffect(() => {
    if (focused === null) return;
    const skip = noReveal.current === focused;
    noReveal.current = null;
    if (skip) return;
    scrollRef.current
      ?.querySelector(`[data-row-id="${CSS.escape(focused)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [focused, sortKey]);

  const { start, end } = visibleWindow(
    order.length,
    rh,
    firstRow * rh,
    viewport > 0 ? viewport : FALLBACK_VIEWPORT,
    overscan,
  );
  const rendered: number[] = [];
  // The focused row is always in the DOM: it is the active descendant.
  if (focusIndex >= 0 && focusIndex < start) rendered.push(focusIndex);
  for (let i = start; i < end; i++) rendered.push(i);
  if (focusIndex >= end) rendered.push(focusIndex);
  const pageRows = Math.max(
    1,
    Math.floor(((viewport > 0 ? viewport : FALLBACK_VIEWPORT) - headerHeight) / rh) - 1,
  );

  // ---- Keyboard.
  const menuAnchor = (): Point => {
    const root = scrollRef.current;
    const row =
      focused !== null ? root?.querySelector(`[data-row-id="${CSS.escape(focused)}"]`) : null;
    if (row) return belowElement(row);
    const r = root?.getBoundingClientRect();
    return { x: Math.round(r?.left ?? 0), y: Math.round((r?.top ?? 0) + headerHeight) };
  };

  const findTyped = (key: string, now: number): number => {
    if (!typeahead || ids.length === 0) return -1;
    const text = (now - typed.current.at < TYPEAHEAD_MS ? typed.current.text : '') + key;
    typed.current = { text, at: now };
    // The same letter again cycles through the rows starting with it.
    const repeat = [...text].every((ch) => ch === text[0]);
    const needle = repeat ? text[0]! : text;
    const from = repeat ? focusIndex + 1 : Math.max(focusIndex, 0);
    for (let k = 0; k < order.length; k++) {
      const i = (from + k) % order.length;
      if (typeahead(order[i]!).toLocaleLowerCase().startsWith(needle)) return i;
    }
    return -1;
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (contextMenu && openContextMenuFromKey(e, () => contextMenu(actionRows()), menuAnchor))
      return;
    // Keys pressed in a control inside a row (a button) are that control's.
    if (e.target !== e.currentTarget || e.altKey) return;
    const mod = primary(e);
    const n = ids.length;
    const cur = focusIndex;
    let to: number;
    switch (e.key) {
      case 'ArrowDown':
        to = cur < 0 ? 0 : cur + 1;
        break;
      case 'ArrowUp':
        to = cur < 0 ? 0 : cur - 1;
        break;
      case 'Home':
        to = 0;
        break;
      case 'End':
        to = n - 1;
        break;
      case 'PageDown':
        to = cur < 0 ? 0 : cur + pageRows;
        break;
      case 'PageUp':
        to = cur < 0 ? 0 : cur - pageRows;
        break;
      case 'Enter': {
        if (mod || e.shiftKey || !onActivate) return;
        const act = actionRows();
        if (act.length) {
          e.preventDefault();
          onActivate(act);
        }
        return;
      }
      case 'Delete':
      case 'Backspace': {
        // Delete everywhere; ⌘⌫ on a Mac (plain Backspace stays the consumer's).
        const isDelete = e.key === 'Delete' ? !mod : isMac && e.metaKey;
        if (!isDelete || !onDelete) return;
        const act = actionRows();
        if (act.length) {
          e.preventDefault();
          onDelete(act);
        }
        return;
      }
      default: {
        // Ctrl/⌘+A, by the physical key so it works in any layout.
        if (mod && !e.shiftKey && (e.key.toLowerCase() === 'a' || e.code === 'KeyA')) {
          e.preventDefault();
          if (n) commit(ids.slice(), focused !== null && indexOf.has(focused) ? focused : ids[0]!);
          return;
        }
        // Space toggles the focused row, unless it is part of a typed name.
        const typing = !!typed.current.text && e.timeStamp - typed.current.at < TYPEAHEAD_MS;
        if (e.key === ' ' && !typing) {
          if (cur >= 0) {
            e.preventDefault();
            toggleAt(cur);
          }
          return;
        }
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
          const hit = findTyped(e.key.toLocaleLowerCase(), e.timeStamp);
          if (hit >= 0) {
            e.preventDefault();
            selectOne(hit);
            revealIndex(hit);
          }
        }
        return;
      }
    }
    if (n === 0) return;
    e.preventDefault();
    to = Math.max(0, Math.min(n - 1, to));
    if (e.shiftKey) extendTo(to, false);
    else if (mod) focusOnly(to);
    else selectOne(to);
    revealIndex(to);
  };

  const handleFocus = (e: ReactFocusEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    // Tabbing in with nothing focused lands on the selection or the first row.
    if (e.timeStamp - lastPointer.current < POINTER_FOCUS_MS) return;
    if (focusIndex >= 0 || ids.length === 0) return;
    const first = selected.find((id) => indexOf.has(id)) ?? ids[0]!;
    commit(inOrder(ids, selectedSet), first);
  };

  // ---- Mouse.
  const onRowMouseDown = (e: ReactMouseEvent, i: number) => {
    if (e.button !== 0) return;
    // Pressing an unselected row selects it now, so dragging it carries it;
    // a press on a selected row waits for the click (a drag keeps them all).
    if (!e.shiftKey && !primary(e) && !selectedSet.has(ids[i]!)) selectOne(i, true);
  };
  const onRowClick = (e: ReactMouseEvent, i: number) => {
    if (e.shiftKey) extendTo(i, primary(e), true);
    else if (primary(e)) toggleAt(i, true);
    else selectOne(i, true);
  };

  const headerMenu = (): CtxItem[] => {
    const optional = columns.filter((c) => c.optional && c.header);
    return [
      ...optional.map((c) => {
        const visible = !view.hidden.includes(c.id);
        return {
          label: c.header,
          checked: visible,
          action: () =>
            updateView((v) => ({
              ...v,
              hidden: visible ? [...v.hidden, c.id] : v.hidden.filter((h) => h !== c.id),
            })),
        };
      }),
      'separator',
      Object.keys(view.widths).length > 0 && {
        label: 'Сбросить ширину колонок',
        action: () => updateView((v) => ({ ...v, widths: {} })),
      },
    ];
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('[data-dt-header]')) {
      openContextMenuFromPointer(e, headerMenu);
      return;
    }
    if (!contextMenu) return;
    const rowEl = target?.closest<HTMLElement>('[data-row-index]');
    const i = rowEl ? Number(rowEl.dataset.rowIndex) : -1;
    if (i < 0 || i >= order.length) {
      openContextMenuFromPointer(e, () => contextMenu([]));
      return;
    }
    let menuRows: T[];
    if (selectedSet.has(ids[i]!)) {
      menuRows = selectedRows();
    } else {
      // As in file managers: the row under the pointer becomes the selection.
      selectOne(i, true);
      menuRows = [order[i]!];
    }
    openContextMenuFromPointer(e, () => contextMenu(menuRows));
  };

  // ---- Header: sorting and resizing.
  const sortBy = (c: DataTableColumn<T>, at: number) => {
    if (at < sortBlockedUntil.current) return;
    const next = nextSort(view.sort, c.id, c.descFirst);
    updateView((v) => ({ ...v, sort: next }));
    onSortChange?.(next);
  };

  const startResize = (e: ReactPointerEvent<HTMLElement>, c: DataTableColumn<T>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    const measured = handle.parentElement?.getBoundingClientRect().width ?? 0;
    const from = measured > 0 ? measured : widthOf(c);
    const startX = e.clientX;
    const min = c.minWidth ?? MIN_WIDTH;
    const pointerId = e.pointerId;
    handle.setPointerCapture?.(pointerId);
    setResizing(c.id);
    const move = (ev: PointerEvent) => {
      const w = Math.max(min, Math.round(from + ev.clientX - startX));
      updateView((v) => (v.widths[c.id] === w ? v : { ...v, widths: { ...v.widths, [c.id]: w } }));
    };
    const stop = (ev: PointerEvent) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      // The click that ends a drag is not a sort.
      sortBlockedUntil.current = ev.timeStamp + 250;
      setResizing(null);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  /** Double-click on an edge: fit the column to what is on screen, or back to its default. */
  const autoFit = (c: DataTableColumn<T>) => {
    const root = scrollRef.current;
    const fit = root
      ? fitWidth(root.querySelectorAll<HTMLElement>(`[data-col="${CSS.escape(c.id)}"]`))
      : 0;
    updateView((v) => {
      const widths = { ...v.widths };
      if (fit > 0) widths[c.id] = Math.max(c.minWidth ?? MIN_WIDTH, Math.min(MAX_FIT, fit + 1));
      else delete widths[c.id];
      return { ...v, widths };
    });
  };

  const edge = (i: number, count: number) => cn(i === 0 && 'pl-3', i === count - 1 && 'pr-3');
  const alignText = (c: DataTableColumn<T>) =>
    c.align === 'end' ? 'text-right' : c.align === 'center' ? 'text-center' : undefined;
  const activeId = focusIndex >= 0 ? `${uid}-r${focusIndex}` : undefined;

  return (
    <div
      ref={attach}
      role="grid"
      aria-label={label}
      aria-multiselectable
      aria-rowcount={order.length + 1}
      aria-activedescendant={activeId}
      tabIndex={0}
      data-empty={order.length === 0 || undefined}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onMouseDownCapture={(e) => {
        lastPointer.current = e.timeStamp;
      }}
      onContextMenu={handleContextMenu}
      onScroll={(e) => setFirstRow(Math.floor(e.currentTarget.scrollTop / rh))}
      className={cn(
        'group/grid relative min-h-0 overflow-auto text-body outline-none',
        // An empty grid has no cursor row to show focus on: the ring goes round the grid.
        'data-[empty]:focus-visible:ring-2 data-[empty]:focus-visible:ring-ring data-[empty]:focus-visible:ring-inset',
        resizing && 'cursor-col-resize',
        className,
      )}
    >
      <div role="rowgroup" data-dt-header className="sticky top-0 z-10" style={{ minWidth: total }}>
        <div
          role="row"
          aria-rowindex={1}
          className="flex border-b border-border bg-card text-caption font-medium text-muted-foreground"
          style={{ height: headerHeight }}
        >
          {shown.map((c, ci) => {
            const sorted = sortColumn?.id === c.id;
            const Arrow = direction === 'asc' ? ChevronUp : ChevronDown;
            return (
              <div
                key={c.id}
                role="columnheader"
                aria-sort={sorted ? (direction === 'asc' ? 'ascending' : 'descending') : undefined}
                data-col={c.id}
                className={cn('relative flex min-w-0 items-center px-2', edge(ci, shown.length))}
                style={cellStyle(c)}
              >
                {c.sortValue ? (
                  <button
                    type="button"
                    // Clicked, never tabbed to: the grid is one Tab stop.
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => sortBy(c, e.timeStamp)}
                    className={cn(
                      'flex h-full min-w-0 flex-1 cursor-default items-center gap-1 outline-none hover:text-foreground',
                      c.align === 'end' && 'flex-row-reverse',
                      c.align === 'center' && 'justify-center',
                      sorted && 'text-foreground',
                    )}
                  >
                    <span className="truncate">{c.header}</span>
                    {sorted && <Arrow size={12} className="shrink-0" aria-hidden />}
                  </button>
                ) : (
                  <span className={cn('min-w-0 flex-1 truncate', alignText(c))}>{c.header}</span>
                )}
                {c.resizable !== false && (
                  <span
                    aria-hidden
                    data-dt-resize={c.id}
                    title="Потяните, чтобы изменить ширину; двойной щелчок — по содержимому"
                    onPointerDown={(e) => startResize(e, c)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      autoFit(c);
                    }}
                    className={cn(
                      'absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize',
                      'before:absolute before:inset-y-1 before:left-1/2 before:w-px before:bg-border',
                      'hover:before:bg-primary/60',
                      resizing === c.id && 'before:bg-primary',
                    )}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {order.length === 0 ? (
        <div role="rowgroup">
          <div role="row">
            <div role="gridcell" aria-colspan={shown.length || 1}>
              {empty}
            </div>
          </div>
        </div>
      ) : (
        <div
          role="rowgroup"
          className="relative"
          style={{ height: order.length * rh, minWidth: total }}
        >
          {rendered.map((i) => {
            const row = order[i]!;
            const id = ids[i]!;
            const isSelected = selectedSet.has(id);
            const isFocused = i === focusIndex;
            const extra = rowProps?.(row);
            return (
              <div
                key={id}
                {...extra}
                id={`${uid}-r${i}`}
                role="row"
                aria-rowindex={i + 2}
                aria-selected={isSelected}
                data-row-id={id}
                data-row-index={i}
                onMouseDown={(e) => onRowMouseDown(e, i)}
                onClick={(e) => onRowClick(e, i)}
                onDoubleClick={(e) => {
                  // A double click on a control in the row (a button) is that control's.
                  if (e.target instanceof Element && e.target.closest(CONTROLS)) return;
                  onActivate?.([row]);
                }}
                className={cn(
                  'absolute inset-x-0 flex cursor-default items-stretch',
                  zebra && i % 2 === 1 && 'bg-muted/40',
                  'not-aria-selected:hover:bg-muted/70',
                  'aria-selected:bg-foreground/[0.07] group-focus-within/grid:aria-selected:bg-primary/15',
                  isFocused &&
                    'group-focus/grid:outline group-focus/grid:outline-1 group-focus/grid:-outline-offset-1 group-focus/grid:outline-ring group-focus-visible/grid:outline-2 group-focus-visible/grid:-outline-offset-2',
                  extra?.className,
                )}
                style={{ top: i * rh, height: rh, scrollMarginTop: headerHeight }}
              >
                {shown.map((c, ci) => (
                  <div
                    key={c.id}
                    role="gridcell"
                    data-col={c.id}
                    data-selectable={c.selectable || undefined}
                    title={c.cellTitle?.(row)}
                    className={cn(
                      'flex min-w-0 items-center overflow-hidden px-2',
                      edge(ci, shown.length),
                      c.className,
                    )}
                    style={cellStyle(c)}
                  >
                    <div
                      className={cn(
                        'min-w-0 flex-1 truncate',
                        alignText(c),
                        c.align === 'end' && 'tabular-nums',
                      )}
                    >
                      {c.cell(row)}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
