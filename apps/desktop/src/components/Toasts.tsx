import { Toaster } from '../shared/ui/sonner';

/** StudentHub's toasts (sonner): bottom right, a coloured status strip on top. */
export function Toasts() {
  return <Toaster position="bottom-right" closeButton={false} visibleToasts={4} />;
}
