import { CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';

import { useToasts } from '../stores/toasts';

const ICONS = {
  info: <Info size={14} className="text-accent" />,
  success: <CheckCircle2 size={14} className="text-success" />,
  error: <TriangleAlert size={14} className="text-danger" />,
};

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className="pointer-events-auto flex items-start gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2.5 shadow-[var(--nx-shadow)]"
        >
          <span className="mt-0.5">{ICONS[t.kind]}</span>
          <p className="flex-1 text-[13px] break-words" data-selectable>
            {t.text}
          </p>
          <button
            type="button"
            aria-label="Скрыть уведомление"
            className="text-faint hover:text-fg"
            onClick={() => dismiss(t.id)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
