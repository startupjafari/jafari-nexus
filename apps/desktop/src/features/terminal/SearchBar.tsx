import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CaseSensitive, Regex, WholeWord, X } from 'lucide-react';
import type { ISearchOptions } from '@xterm/addon-search';

import { IconButton } from '../../components/Button';
import { useUi } from '../../stores/ui';
import { getTerm } from './registry';
import { regexProblem } from './safeRegex';

const DECORATIONS: ISearchOptions['decorations'] = {
  matchBackground: '#a1620755',
  matchOverviewRuler: '#d97706',
  activeMatchBackground: '#f59e0bcc',
  activeMatchColorOverviewRuler: '#f59e0b',
};

/** Find in the scrollback of one terminal (Ctrl+Shift+F). */
export function SearchBar({ sessionId }: { sessionId: string }) {
  const close = () => {
    getTerm(sessionId)?.search.clearDecorations();
    useUi.getState().setSearch(null);
    getTerm(sessionId)?.term.focus();
  };
  const [query, setQuery] = useState('');
  const [opts, setOpts] = useState({ caseSensitive: false, wholeWord: false, regex: false });
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const problem = opts.regex && query ? regexProblem(query) : null;

  useEffect(() => {
    // Next frame: a closing dialog (palette) restores focus to the terminal
    // first; take it back after that.
    const raf = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    const h = getTerm(sessionId);
    if (!h) return () => cancelAnimationFrame(raf);
    const sub = h.search.onDidChangeResults((r) =>
      setResult({ index: r.resultIndex, count: r.resultCount }),
    );
    return () => {
      cancelAnimationFrame(raf);
      sub.dispose();
    };
  }, [sessionId]);

  type Opts = typeof opts;
  const find = (dir: 'next' | 'prev', incremental = false, q = query, o: Opts = opts) => {
    const h = getTerm(sessionId);
    if (!h) return;
    if (!q || (o.regex && regexProblem(q))) {
      h.search.clearDecorations();
      setResult(null);
      return;
    }
    const so: ISearchOptions = { ...o, incremental, decorations: DECORATIONS };
    const found = dir === 'next' ? h.search.findNext(q, so) : h.search.findPrevious(q, so);
    if (!found) setResult({ index: -1, count: 0 });
  };

  const toggle = (k: keyof typeof opts, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={opts[k]}
      onClick={() => {
        const next = { ...opts, [k]: !opts[k] };
        setOpts(next);
        find('next', true, query, next);
      }}
      className={`flex size-8 items-center justify-center rounded-lg transition-colors ${opts[k] ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
    >
      {icon}
    </button>
  );

  return (
    <div
      role="search"
      aria-label="Поиск в терминале"
      className="absolute top-2 right-4 z-10 flex flex-col gap-1 rounded-xl border border-border bg-popover p-1.5 shadow-float"
    >
      <div className="flex items-center gap-1">
        <input
          ref={input}
          aria-label="Найти"
          placeholder="Найти"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            find('next', true, e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              find(e.shiftKey ? 'prev' : 'next');
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
          className={`h-8 w-60 rounded-lg border bg-background px-2.5 text-[13px] outline-none transition-[border-color,box-shadow] dark:bg-input/30 ${problem ? 'border-destructive ring-4 ring-destructive/15' : 'border-input focus:border-ring focus:ring-4 focus:ring-ring/15'}`}
        />
        {toggle('caseSensitive', 'Учитывать регистр', <CaseSensitive size={14} />)}
        {toggle('wholeWord', 'Слово целиком', <WholeWord size={14} />)}
        {toggle('regex', 'Регулярное выражение', <Regex size={14} />)}
        <span
          className="w-16 text-center text-[11px] text-muted-foreground tabular-nums"
          aria-live="polite"
        >
          {result === null
            ? ''
            : result.count === 0
              ? 'нет'
              : `${result.index + 1} из ${result.count}`}
        </span>
        <IconButton
          label="Предыдущее (Shift+Enter)"
          icon={<ArrowUp size={14} />}
          onClick={() => find('prev')}
        />
        <IconButton
          label="Следующее (Enter)"
          icon={<ArrowDown size={14} />}
          onClick={() => find('next')}
        />
        <IconButton label="Закрыть поиск (Esc)" icon={<X size={14} />} onClick={close} />
      </div>
      {problem && (
        <p role="alert" className="px-1 text-[11px] text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
