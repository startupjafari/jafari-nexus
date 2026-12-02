import { create } from 'zustand';
import type { DangerReport, Snippet } from '@jafari-terminal/shared-types';

import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useBroadcast, isBroadcasting } from '../../stores/broadcast';
import { activeSessionId } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { toast } from '../../stores/toasts';
import { useUi } from '../../stores/ui';
import { getTerm } from '../terminal/registry';
import { fillVars, parseVars } from './vars';

/**
 * Running a snippet: fill variables → (execute only) check for destructive
 * commands and confirm → type it into the active terminal (and, in
 * broadcast mode, into every selected session).
 */
interface RunState {
  snippet: Snippet | null;
  execute: boolean;
  sessionId: string | null;
  stage: 'vars' | 'confirm' | null;
  command: string;
  danger: DangerReport | null;
  /** How many sessions will receive it. */
  targets: number;
  cancel: () => void;
}

export const useSnippetRun = create<RunState>(() => ({
  snippet: null,
  execute: false,
  sessionId: null,
  stage: null,
  command: '',
  danger: null,
  targets: 1,
  cancel: () => useSnippetRun.setState({ snippet: null, stage: null, danger: null }),
}));

function targetSession(): string | null {
  const sid = activeSessionId();
  if (!sid || !getTerm(sid)) {
    toast.info('Нет открытого терминала — откройте вкладку и повторите');
    return null;
  }
  if (useSessions.getState().sessions[sid]?.state !== 'connected') {
    toast.info('Сессия в активной панели не подключена');
    return null;
  }
  return sid;
}

export function startSnippet(snippet: Snippet, execute: boolean) {
  const sessionId = targetSession();
  if (!sessionId) return;
  const targets = isBroadcasting(sessionId) ? useBroadcast.getState().ids.length : 1;
  useSnippetRun.setState({
    snippet,
    execute,
    sessionId,
    targets,
    danger: null,
    command: snippet.command,
  });
  if (parseVars(snippet.command).length) useSnippetRun.setState({ stage: 'vars' });
  else void withValues({});
}

/** After variables are known: check (when executing) and send. */
export async function withValues(values: Record<string, string>) {
  const st = useSnippetRun.getState();
  if (!st.snippet || !st.sessionId) return;
  const command = fillVars(st.snippet.command, values);
  if (!command.trim()) {
    toast.info('Пустая команда после подстановки переменных');
    st.cancel();
    return;
  }
  useSnippetRun.setState({ command });
  if (st.execute) {
    let danger: DangerReport;
    try {
      danger = await api.commandAssess(command);
    } catch (e) {
      toast.error(describeError(e));
      st.cancel();
      return;
    }
    if (danger.dangerous) {
      useSnippetRun.setState({ stage: 'confirm', danger });
      return;
    }
  }
  send();
}

/** Types the prepared command; called directly or after confirmation. */
export function send() {
  const { sessionId, command, execute, cancel } = useSnippetRun.getState();
  const h = sessionId ? getTerm(sessionId) : undefined;
  cancel();
  if (!h || !sessionId) return;
  useUi.getState().setView('terminals');
  h.input.push(asPaste(command, h.term.modes.bracketedPasteMode));
  if (execute) h.input.push('\r');
  h.term.focus();
}

/**
 * Text as a paste: line breaks become CR (what Enter sends) and, when the
 * shell asked for bracketed paste, the block is wrapped so a multi-line
 * snippet is not executed line by line. An embedded end marker is removed
 * so the text cannot break out of the bracket.
 */
export function asPaste(text: string, bracketed: boolean): string {
  const body = text.replace(/\r?\n/g, '\r');
  if (!bracketed) return body;
  // eslint-disable-next-line no-control-regex
  return `\x1b[200~${body.replace(/\x1b\[20[01]~/g, '')}\x1b[201~`;
}
