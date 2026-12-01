import { useState } from 'react';

import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { Checkbox } from '../shared/ui/checkbox';
import { cancelClose, closeQuestion, confirmClose, useCloseQuestion } from './closeGuard';
import { dialogActionFirst } from './platform';

/** The question before the window closes with live sessions (closeGuard.ts). */
export function CloseConfirm() {
  const { open, sessions } = useCloseQuestion();
  const [dontAsk, setDontAsk] = useState(false);
  const cancel = () => {
    setDontAsk(false);
    cancelClose();
  };
  const cancelButton = (
    <Button key="cancel" onClick={cancel}>
      Отмена
    </Button>
  );
  // Enter closes: the user already asked to close once. Named apart from the
  // dialog's own ✕ («Закрыть»), which only dismisses the question.
  const closeButton = (
    <Button
      key="close"
      variant="danger"
      aria-label="Закрыть окно"
      data-autofocus
      onClick={() => void confirmClose(dontAsk)}
    >
      Закрыть
    </Button>
  );
  return (
    <Dialog
      open={open}
      title={closeQuestion(sessions)}
      onClose={cancel}
      footer={dialogActionFirst ? [closeButton, cancelButton] : [cancelButton, closeButton]}
    >
      <div className="flex flex-col gap-3 text-[13px]">
        <p className="text-muted-foreground">
          Локальные терминалы и SSH-подключения будут завершены.
        </p>
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={dontAsk} onCheckedChange={(c) => setDontAsk(c === true)} />
          Больше не спрашивать
        </label>
      </div>
    </Dialog>
  );
}
