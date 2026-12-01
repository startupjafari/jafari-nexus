import { useState } from 'react';

import { Dialog, DialogActions } from '../components/Dialog';
import { Checkbox } from '../shared/ui/checkbox';
import { cancelClose, closeQuestion, confirmClose, useCloseQuestion } from './closeGuard';
import { APP_NAME } from './windowTitle';

/**
 * The question before the window closes with live sessions (closeGuard.ts),
 * or before «Выход» ends the sessions of every window. In-app rather than a
 * native alert because of «Больше не спрашивать».
 */
export function CloseConfirm() {
  const { open, sessions, mode } = useCloseQuestion();
  const quitting = mode === 'quit';
  const [dontAsk, setDontAsk] = useState(false);
  const cancel = () => {
    setDontAsk(false);
    cancelClose();
  };
  return (
    <Dialog
      open={open}
      title={closeQuestion(sessions)}
      onClose={cancel}
      footer={
        <DialogActions
          // The person asked to close: not styled destructive (HIG Alerts), so
          // Enter closes. Named apart from a generic «Закрыть».
          primary={{
            label: quitting ? 'Завершить' : 'Закрыть',
            ariaLabel: quitting ? `Завершить ${APP_NAME}` : 'Закрыть окно',
            onClick: () => void confirmClose(dontAsk),
          }}
          cancel={cancel}
        />
      }
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <p className="text-muted-foreground">
          {quitting
            ? 'Локальные терминалы и SSH-подключения во всех окнах будут завершены.'
            : 'Локальные терминалы и SSH-подключения будут завершены.'}
        </p>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={dontAsk} onCheckedChange={(c) => setDontAsk(c === true)} />
          Больше не спрашивать
        </label>
      </div>
    </Dialog>
  );
}
