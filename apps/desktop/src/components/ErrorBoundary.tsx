import { Component, type ErrorInfo, type ReactNode } from 'react';

import { reportToCore } from '../boot';

/** A render error shows a recoverable screen instead of a blank window. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportToCore(
      'error',
      `render error: ${error.stack ?? error.message}\n${info.componentStack ?? ''}`,
    );
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-4 bg-background p-8 text-center text-foreground"
      >
        <span className="flex size-12 items-center justify-center rounded-2xl bg-destructive/10 text-2xl text-destructive">
          !
        </span>
        <h1 className="text-title">Интерфейс столкнулся с ошибкой</h1>
        <p
          className="max-w-xl rounded-xl bg-muted px-4 py-3 font-mono text-mono text-muted-foreground"
          data-selectable
        >
          {this.state.error.message}
        </p>
        <p className="text-caption text-muted-foreground/70">
          Подробности записаны в журнал приложения. Сессии в ядре продолжают работать.
        </p>
        <button
          type="button"
          className="h-(--control-md) rounded-lg bg-primary px-3 text-label text-primary-foreground transition-colors hover:bg-primary/90 active:bg-primary/80"
          onClick={() => location.reload()}
        >
          Перезагрузить интерфейс
        </button>
      </div>
    );
  }
}
