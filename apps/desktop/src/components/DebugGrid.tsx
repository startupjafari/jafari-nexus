import { useUi } from '../stores/ui';

/**
 * The 4 px debug grid (Ctrl+Shift+G, Вид → Отладочная сетка): thin lines every
 * 4 px and stronger ones every 16 px over the whole window, to check that edges
 * and centres sit on the grid (ADR-0020). It never takes a click.
 */
export function DebugGrid() {
  const on = useUi((s) => s.debugGrid);
  if (!on) return null;
  const fine = 'rgb(255 0 128 / 0.10)';
  const strong = 'rgb(255 0 128 / 0.28)';
  const lines = (color: string, step: string) =>
    [
      `repeating-linear-gradient(to right, ${color} 0 1px, transparent 1px ${step})`,
      `repeating-linear-gradient(to bottom, ${color} 0 1px, transparent 1px ${step})`,
    ].join(', ');
  return (
    <div
      aria-hidden
      data-slot="debug-grid"
      className="pointer-events-none fixed inset-0 z-[2147483647]"
      style={{
        backgroundImage: `${lines(strong, 'var(--s-4)')}, ${lines(fine, 'var(--s-1)')}`,
      }}
    >
      <div className="absolute right-2 bottom-2 rounded-sm bg-black/70 px-2 font-mono text-mono leading-6 text-white">
        сетка 4 px · Ctrl+Shift+G
      </div>
    </div>
  );
}
