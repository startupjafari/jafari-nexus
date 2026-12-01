import { describe, expect, it } from 'vitest';

import { fuzzyFilter, fuzzyScore } from './fuzzy';

describe('fuzzy', () => {
  it('matches subsequences, case-insensitively', () => {
    expect(fuzzyScore('Новый терминал', 'нт')).not.toBeNull();
    expect(fuzzyScore('Новый терминал', 'НОВ')).not.toBeNull();
    expect(fuzzyScore('Новый терминал', 'xyz')).toBeNull();
  });

  it('matches query words in any order', () => {
    expect(fuzzyScore('Подключиться: fixture … connect ssh', 'connect fixture')).not.toBeNull();
    expect(fuzzyScore('Подключиться: fixture', 'fixture nothing')).toBeNull();
  });

  it('ranks word starts and runs higher', () => {
    const items = ['Разделить вправо', 'Подключиться: prod-web', 'Поиск в терминале'];
    expect(fuzzyFilter(items, 'поиск', (x) => x)[0]).toBe('Поиск в терминале');
    expect(fuzzyFilter(items, 'prod', (x) => x)).toEqual(['Подключиться: prod-web']);
    expect(fuzzyFilter(items, '', (x) => x)).toEqual(items);
  });
});
