import { invoke } from '@tauri-apps/api/core';

import { toIpcError } from '../ipc/errors';
import { OS, type Os } from './platform';

/**
 * Yes/no confirmations as native system alerts (tauri-plugin-dialog, ADR-0018),
 * so the OS draws them: NSAlert sheet on macOS, TaskDialog on Windows,
 * GtkMessageDialog on Linux. In-app dialogs stay for questions that need more
 * than text (previews, checkboxes, fields): they use `DialogActions`.
 */
export interface ConfirmOptions {
  /** The question, e.g. «Удалить группу «Прод»?». */
  title: string;
  /** Consequences, one or two sentences. */
  message?: string;
  /** Label of the button that does it: a verb, e.g. «Удалить». */
  action: string;
}

export interface ConfirmActionOptions extends ConfirmOptions {
  /** Label of the safe button; «Отмена» by default. */
  cancel?: string;
}

export type ConfirmKind = 'destructive' | 'action';

export interface ConfirmRequest extends ConfirmActionOptions {
  kind: ConfirmKind;
}

/** Replaces the native alert (tests, previews). Resolves `true` to proceed. */
export type ConfirmHandler = (req: ConfirmRequest) => boolean | Promise<boolean>;

const CANCEL_LABEL = 'Отмена';
const APP_NAME = 'Jafari Terminal';

let handler: ConfirmHandler | null = null;

/**
 * Tests only: answer confirmations with `next` instead of the native alert
 * (`null` restores it). Without a stub, jsdom tests go through `mockIPC`
 * like any other plugin command.
 */
export function setConfirmHandlerForTesting(next: ConfirmHandler | null) {
  handler = next;
}

/**
 * Wire payload of `plugin:dialog|message` for one OS. Exported for tests.
 *
 * The plugin maps `OkCancelCustom: [ok, cancel]` onto each toolkit, which
 * places the buttons itself:
 * - macOS NSAlert: the first button is trailing and the default (Return);
 *   the second sits to its left (HIG Alerts: default trailing, Cancel leading).
 * - Windows TaskDialog: buttons left to right in the given order, so the action
 *   is leftmost and Cancel rightmost (ContentDialog order); Esc → Cancel.
 *   The caption is the app name and the question goes into the body, because
 *   the plugin cannot set a TaskDialog main instruction.
 * - Linux GtkMessageDialog: buttons left to right in the order added (GTK adds
 *   Cancel first itself for its stock buttons), so the pair is sent reversed to
 *   get Cancel left, action right (GNOME HIG). The result is the pressed
 *   button's label, so the swap does not change what counts as «yes».
 */
export function nativeConfirmPayload(req: ConfirmRequest, os: Os = OS) {
  const cancel = req.cancel || CANCEL_LABEL;
  const kind = req.kind === 'destructive' ? 'warning' : 'info';
  if (os === 'windows') {
    return {
      title: APP_NAME,
      message: req.message ? `${req.title}\n\n${req.message}` : req.title,
      kind,
      buttons: { OkCancelCustom: [req.action, cancel] as [string, string] },
    };
  }
  return {
    title: req.title,
    message: req.message ?? '',
    kind,
    buttons: {
      OkCancelCustom: (os === 'linux' ? [cancel, req.action] : [req.action, cancel]) as [
        string,
        string,
      ],
    },
  };
}

async function ask(req: ConfirmRequest): Promise<boolean> {
  if (handler) return handler(req);
  // Same command as ipc/dialog.ts `ask()`, called here because that helper
  // only reports whether the *first* label was pressed, and Linux sends the
  // pair reversed.
  let pressed: unknown;
  try {
    pressed = await invoke<string>('plugin:dialog|message', nativeConfirmPayload(req));
  } catch (e) {
    throw toIpcError(e);
  }
  // Esc / closing the alert yields the plugin's own `Cancel`, never the label.
  return pressed === req.action;
}

/**
 * Asks before something that cannot be undone (delete, discard, disconnect).
 * Warning-styled; resolves `true` only when the action button is pressed.
 */
export function confirmDestructive(opts: ConfirmOptions): Promise<boolean> {
  return ask({ ...opts, kind: 'destructive' });
}

/** Asks a plain yes/no question; resolves `true` only for the action button. */
export function confirmAction(opts: ConfirmActionOptions): Promise<boolean> {
  return ask({ ...opts, kind: 'action' });
}
