import { describe, expect, it } from 'vitest';

import { isProductionGroup } from './serverGroup';

describe('production groups', () => {
  it('recognises Production by a whole word of the name', () => {
    for (const name of [
      'Production',
      'prod',
      'PROD-EU',
      'prod2',
      'my prod servers',
      'production_db',
      'Прод',
      'Продакшн',
      'Боевой',
      'Боевые сервера',
    ])
      expect(isProductionGroup({ name }), name).toBe(true);
  });

  it('a word that only starts the same is not Production', () => {
    for (const name of ['Products', 'Продажи', 'Продукт', 'reproduce', 'Staging', ''])
      expect(isProductionGroup({ name }), name).toBe(false);
    expect(isProductionGroup(null)).toBe(false);
  });
});
