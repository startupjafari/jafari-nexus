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
        className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center"
      >
        <h1 className="text-base font-semibold">Интерфейс столкнулся с ошибкой</h1>
        <p className="max-w-xl font-mono text-xs text-muted-foreground" data-selectable>
          {this.state.error.message}
        </p>
        <p className="text-xs text-muted-foreground/70">
          Подробности записаны в журнал приложения. Сессии в ядре продолжают работать.
        </p>
        <button
          type="button"
          className="h-8 rounded-lg bg-primary px-3 text-primary-foreground"
          onClick={() => location.reload()}
        >
          Перезагрузить интерфейс
        </button>
      </div>
    );
  }
}
