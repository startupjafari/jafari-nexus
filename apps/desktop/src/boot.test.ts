import { afterEach, describe, expect, it } from 'vitest';

import { installContextMenuGuard, keepsNativeContextMenu } from './boot';

function html(markup: string, doc: Document = document): HTMLElement {
  const host = doc.createElement('div');
  host.innerHTML = markup;
  doc.body.append(host);
  return host;
}

/** Right-clicks `el` and reports whether the native menu was suppressed. */
function rightClick(el: Element): boolean {
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
}

afterEach(() => {
  document.body.innerHTML = '';
  document.getSelection()?.removeAllRanges();
});

describe('keepsNativeContextMenu', () => {
  it('keeps the menu inside editable text', () => {
    const root = html(`
      <input id="text" />
      <input id="search" type="search" />
      <textarea id="area"></textarea>
      <div contenteditable><p><b id="rich">x</b></p></div>
    `);
    for (const id of ['text', 'search', 'area', 'rich']) {
      expect(keepsNativeContextMenu(root.querySelector(`#${id}`), ''), id).toBe(true);
    }
  });

  it('drops it for chrome, non-text inputs and the terminal', () => {
    const root = html(`
      <button id="button">x</button>
      <input id="check" type="checkbox" />
      <input id="range" type="range" />
      <div contenteditable="false"><span id="locked">x</span></div>
      <textarea id="xterm" class="xterm-helper-textarea"></textarea>
    `);
    for (const id of ['button', 'check', 'range', 'locked', 'xterm']) {
      expect(keepsNativeContextMenu(root.querySelector(`#${id}`), ''), id).toBe(false);
    }
    expect(keepsNativeContextMenu(null, '')).toBe(false);
    expect(keepsNativeContextMenu(document, '')).toBe(false);
  });

  it('keeps it on selectable text only while something is selected', () => {
    const root = html('<dd data-selectable><span id="fp">SHA256:abc</span></dd>');
    const fp = root.querySelector('#fp');
    expect(keepsNativeContextMenu(fp, '')).toBe(false);
    expect(keepsNativeContextMenu(fp, 'SHA256')).toBe(true);
    // A selection elsewhere doesn't turn a plain element into text.
    expect(keepsNativeContextMenu(root, 'SHA256')).toBe(false);
  });
});

describe('context menu guard', () => {
  it('is installed on the document by boot', () => {
    const root = html(
      '<p id="plain">x</p><input id="field" /><span data-selectable id="sel">ab</span>',
    );
    expect(rightClick(root.querySelector('#plain')!)).toBe(true);
    expect(rightClick(root.querySelector('#field')!)).toBe(false);
    expect(rightClick(root.querySelector('#sel')!)).toBe(true);

    const range = document.createRange();
    range.selectNodeContents(root.querySelector('#sel')!);
    document.getSelection()!.addRange(range);
    expect(rightClick(root.querySelector('#sel')!)).toBe(false);
  });

  it('can be removed', () => {
    const doc = document.implementation.createHTMLDocument('');
    const remove = installContextMenuGuard(doc);
    const plain = html('<p>x</p>', doc);
    expect(rightClick(plain)).toBe(true);
    remove();
    expect(rightClick(plain)).toBe(false);
  });
});
