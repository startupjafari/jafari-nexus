import { create } from 'zustand';

import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useSessions } from '../../stores/sessions';
import { toast } from '../../stores/toasts';

const ACK_KEY = 'nx.sessionLogWarningAck';

/** The warning shown before a session log starts (unless acknowledged). */
export const useLogConfirm = create<{ sessionId: string | null }>(() => ({ sessionId: null }));

export async function setLogging(sessionId: string, enable: boolean) {
  try {
    const name = await api.sessionSetLogging(sessionId, enable);
    toast.info(enable ? `Запись лога: ${name}` : 'Запись лога остановлена');
  } catch (e) {
    toast.error(describeError(e));
  }
}

/** Menu/palette entry point: on → warn first (once), off → stop. */
export function toggleLogging(sessionId: string) {
  const on = !!useSessions.getState().sessions[sessionId]?.logging;
  if (on) return void setLogging(sessionId, false);
  if (localStorage.getItem(ACK_KEY) === '1') return void setLogging(sessionId, true);
  useLogConfirm.setState({ sessionId });
}

export function acknowledgeLogWarning(dontAskAgain: boolean) {
  if (dontAskAgain) localStorage.setItem(ACK_KEY, '1');
}
