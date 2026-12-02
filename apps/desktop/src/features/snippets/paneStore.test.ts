import { beforeEach, describe, expect, it } from 'vitest';

import { useUi } from '../../stores/ui';
import {
  clampPaneWidth,
  hideSnippetsPane,
  PANE_WIDTH_DEFAULT,
  PANE_WIDTH_MAX,
  PANE_WIDTH_MIN,
  readSavedPane,
  requestNewSnippet,
  toggleSnippetsPane,
  useSnippetsPane,
} from './paneStore';

const KEY = 'jafari-terminal.snippetsPane';
const saved = () => JSON.parse(localStorage.getItem(KEY) ?? 'null');

beforeEach(() => {
  localStorage.clear();
  useSnippetsPane.setState({
    open: false,
    width: PANE_WIDTH_DEFAULT,
    onlyFavorites: false,
    collapsed: [],
    pendingNew: false,
    pendingFocus: false,
  });
  useUi.setState({ view: 'terminals' });
});

describe('snippets pane store', () => {
  it('keeps the width between 240 and 420 px', () => {
    expect(PANE_WIDTH_MIN).toBe(240);
    expect(PANE_WIDTH_MAX).toBe(420);
    expect(clampPaneWidth(100)).toBe(240);
    expect(clampPaneWidth(999)).toBe(420);
    expect(clampPaneWidth(301.6)).toBe(302);
    expect(clampPaneWidth(Number.NaN)).toBe(PANE_WIDTH_DEFAULT);
    useSnippetsPane.getState().setWidth(1000);
    expect(useSnippetsPane.getState().width).toBe(420);
    expect(saved()).toMatchObject({ width: 420 });
  });

  it('restores what the last run kept and ignores damaged values', () => {
    expect(readSavedPane()).toEqual({
      open: false,
      width: PANE_WIDTH_DEFAULT,
      onlyFavorites: false,
    });
    localStorage.setItem(KEY, JSON.stringify({ open: true, width: 10, onlyFavorites: 'yes' }));
    expect(readSavedPane()).toEqual({ open: true, width: 240, onlyFavorites: false });
    localStorage.setItem(KEY, '{not json');
    expect(readSavedPane().open).toBe(false);
  });

  it('toggles in the terminals view; elsewhere it shows the pane there', () => {
    toggleSnippetsPane();
    expect(useSnippetsPane.getState()).toMatchObject({ open: true, pendingFocus: true });
    expect(saved()).toMatchObject({ open: true });
    toggleSnippetsPane();
    expect(useSnippetsPane.getState().open).toBe(false);
    expect(saved()).toMatchObject({ open: false });

    useSnippetsPane.setState({ open: true });
    useUi.setState({ view: 'settings' });
    toggleSnippetsPane();
    expect(useUi.getState().view).toBe('terminals');
    expect(useSnippetsPane.getState().open).toBe(true);
  });

  it('folds categories for the session only', () => {
    useSnippetsPane.getState().toggleCategory('ops');
    useSnippetsPane.getState().toggleCategory('');
    expect(useSnippetsPane.getState().collapsed).toEqual(['ops', '']);
    useSnippetsPane.getState().toggleCategory('ops');
    expect(useSnippetsPane.getState().collapsed).toEqual(['']);
    expect(saved()).toBeNull();
  });

  it('a new-snippet request opens the pane in the terminals view; hiding drops it', () => {
    useUi.setState({ view: 'servers' });
    requestNewSnippet();
    expect(useUi.getState().view).toBe('terminals');
    expect(useSnippetsPane.getState()).toMatchObject({ open: true, pendingNew: true });
    hideSnippetsPane();
    expect(useSnippetsPane.getState()).toMatchObject({ open: false, pendingNew: false });
  });
});
