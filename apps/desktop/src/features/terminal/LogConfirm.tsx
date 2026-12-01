import { useState } from 'react';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { acknowledgeLogWarning, setLogging, useLogConfirm } from './logging';

export function LogConfirm() {
  const sessionId = useLogConfirm((s) => s.sessionId);
  const [dontAsk, setDontAsk] = useState(false);
  const close = () => useLogConfirm.setState({ sessionId: null });
  return (
    <Dialog
      open={sessionId !== null}
      title="Записывать лог сессии?"
      onClose={close}
      width={500}
      footer={
        <>
          <Button onClick={close}>Отмена</Button>
          <Button
            variant="primary"
            onClick={() => {
              acknowledgeLogWarning(dontAsk);
              if (sessionId) void setLogging(sessionId, true);
              close();
            }}
          >
            Начать запись
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[13px]">
        <p>
          В файл пишется всё, что сессия <b>выводит</b> на экран.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
          <li>
            Ввод с клавиатуры не записывается — пароль, набранный в ответ на запрос (без эха), в лог
            не попадёт.
          </li>
          <li>
            Но если команда <b>сама выводит</b> секрет (например <code>cat .env</code>), он окажется
            в файле.
          </li>
          <li>
            Файлы лежат локально в данных приложения (доступ только у вашей учётной записи), с
            ротацией по размеру — см. «Настройки → Логи сессий».
          </li>
        </ul>
        <label className="mt-1 flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={dontAsk}
            onChange={(e) => setDontAsk(e.target.checked)}
            className="accent-[var(--nx-accent)]"
          />
          Больше не предупреждать
        </label>
      </div>
    </Dialog>
  );
}
