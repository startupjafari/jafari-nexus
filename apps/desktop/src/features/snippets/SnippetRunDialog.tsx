import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { send, useSnippetRun, withValues } from './run';
import { parseVars } from './vars';

export function SnippetRunDialog() {
  const { snippet, stage, danger, command, targets, execute, cancel } = useSnippetRun();
  return (
    <>
      <Dialog
        open={stage === 'vars'}
        title={`Сниппет «${snippet?.name ?? ''}»`}
        onClose={cancel}
        width={520}
      >
        {stage === 'vars' && snippet && (
          <VarsForm key={snippet.id} command={snippet.command} execute={execute} />
        )}
      </Dialog>
      <Dialog
        open={stage === 'confirm'}
        title="Опасная команда"
        onClose={cancel}
        width={540}
        footer={
          <>
            <Button onClick={cancel}>Отмена</Button>
            <Button variant="danger" onClick={send}>
              Выполнить{targets > 1 ? ` в ${targets} сессиях` : ''}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[13px]">
          <p className="flex items-start gap-2">
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-destructive" />
            <span>
              Команда может удалить данные или остановить машину
              {targets > 1 && (
                <>
                  {' '}
                  — и будет выполнена <b>сразу в {targets} сессиях</b> (broadcast)
                </>
              )}
              .
            </span>
          </p>
          <pre className="max-h-40 overflow-auto rounded border border-border bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
            {command}
          </pre>
          <ul className="list-disc pl-5 text-xs text-muted-foreground" aria-label="Причины">
            {danger?.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      </Dialog>
    </>
  );
}

function VarsForm({ command, execute }: { command: string; execute: boolean }) {
  const vars = parseVars(command);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(vars.map((v) => [v.name, v.default])),
  );
  const cancel = useSnippetRun((s) => s.cancel);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void withValues(values);
      }}
    >
      <pre className="overflow-auto rounded border border-border bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
        {command}
      </pre>
      {vars.map((v) => (
        <Field key={v.name} label={v.name}>
          {(id) => (
            <TextInput
              id={id}
              className="w-full font-mono"
              value={values[v.name] ?? ''}
              onChange={(e) => setValues((o) => ({ ...o, [v.name]: e.target.value }))}
            />
          )}
        </Field>
      ))}
      <div className="flex justify-end gap-2">
        <Button onClick={cancel}>Отмена</Button>
        <Button type="submit" variant="primary">
          {execute ? 'Выполнить' : 'Вставить'}
        </Button>
      </div>
    </form>
  );
}
