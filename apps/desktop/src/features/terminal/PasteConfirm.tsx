import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { useSessions } from '../../stores/sessions';
import { previewPaste } from './sanitize';

/** Multi-line paste may run commands: show what will be pasted and ask. */
export function PasteConfirm() {
  const { paste, resolvePaste } = useSessions();
  const preview = paste ? previewPaste(paste.text) : null;
  return (
    <Dialog
      open={paste !== null}
      title="Вставить несколько строк?"
      onClose={() => resolvePaste(false)}
      width={560}
      footer={
        <>
          <Button onClick={() => resolvePaste(false)}>Отмена</Button>
          <Button variant="primary" autoFocus onClick={() => resolvePaste(true)}>
            Вставить
          </Button>
        </>
      }
    >
      <p className="mb-2 text-[13px] text-muted-foreground">
        Текст содержит перевод строки — shell может сразу выполнить команды.
      </p>
      {preview && (
        <pre
          className="max-h-56 overflow-auto rounded border border-border bg-muted p-2 font-mono text-xs whitespace-pre-wrap"
          data-selectable
        >
          {preview.lines.join('\n')}
          {preview.more > 0 && `\n… ещё строк: ${preview.more}`}
        </pre>
      )}
    </Dialog>
  );
}
