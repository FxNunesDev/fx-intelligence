import { describe, expect, it } from 'vitest';
import { PANEL_ICONS } from './panel-icons';

describe('ícones da barra superior', () => {
  it('define um símbolo pixel art distinto para cada função', () => {
    const icons = Object.values(PANEL_ICONS);
    expect(icons).toHaveLength(9);
    expect(new Set(icons).size).toBe(icons.length);
    for (const icon of icons) {
      expect(icon).toContain('viewBox="0 0 12 10"');
      expect(icon).toContain('shape-rendering="crispEdges"');
      expect(icon).toContain('<path');
    }
  });
});
