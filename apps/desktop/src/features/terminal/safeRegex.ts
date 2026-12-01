/**
 * The terminal search runs JavaScript regexes over the whole scrollback on
 * the UI thread; a backtracking-heavy pattern could freeze the window. Only
 * patterns without the known catastrophic shapes are allowed.
 */
export function regexProblem(pattern: string): string | null {
  if (pattern.length > 200) return 'Слишком длинное выражение (до 200 символов)';
  try {
    new RegExp(pattern);
  } catch {
    return 'Некорректное регулярное выражение';
  }
  if (/\\[1-9]|\\k</.test(pattern)) return 'Обратные ссылки не поддерживаются';
  if (/\(\?<?[=!]/.test(pattern)) return 'Lookahead/lookbehind не поддерживаются';
  // A quantified group that itself contains a quantifier: (a+)+, (\w*)*, (x{2,})+ …
  if (/\((?:[^()\\]|\\.)*[+*}?](?:[^()\\]|\\.)*\)\s*[+*{]/.test(pattern))
    return 'Вложенные повторы (вида (a+)+) могут «повесить» поиск';
  // Alternation inside a repeated group: (a|a)*.
  if (/\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*[+*{]/.test(pattern))
    return 'Повтор группы с альтернативами может «повесить» поиск';
  return null;
}
