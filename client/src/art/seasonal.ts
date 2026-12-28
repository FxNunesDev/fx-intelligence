// Decorações procedurais em pixel art. Mesma escala dos móveis do escritório.
import { PixelBuf } from './core/pixbuf';
import type { BufSprite } from './core/sprite';

export type SeasonalProp = 'tree' | 'gift' | 'pumpkin' | 'ghost' | 'wreath' | 'bat';

export function renderSeasonalProp(kind: SeasonalProp): BufSprite {
  const b = new PixelBuf(40, 64);
  const rect = (x: number, y: number, w: number, h: number, c: string) => b.rect(x, y, w, h, c);
  if (kind === 'tree') {
    b.shadow(20, 59, 18, 3, '#252c39', 0.22);
    // tronco
    rect(17, 47, 6, 12, '#6b4a32');
    rect(18, 47, 2, 12, '#8a6243');
    rect(22, 47, 1, 12, '#4a3222');
    // estrela no topo
    const star = ['..y..', '.yyy.', 'yyyyy', '.yyy.', '..y..'];
    b.stamp(star, 18, 2, { y: '#ffd76a' });
    b.set(20, 4, '#fff2c4');
    // camadas triangulares com sombreado (luz vinda da esquerda)
    const tiers: readonly { top: number; bottom: number; half: number }[] = [
      { top: 8, bottom: 17, half: 7 },
      { top: 15, bottom: 26, half: 10 },
      { top: 24, bottom: 36, half: 13 },
      { top: 34, bottom: 47, half: 16 },
      { top: 45, bottom: 54, half: 17 },
    ];
    for (const t of tiers) {
      for (let y = t.top; y < t.bottom; y++) {
        const k = (y - t.top) / Math.max(1, t.bottom - t.top - 1);
        const half = 2 + (t.half - 2) * k;
        const x0 = Math.round(20 - half);
        const x1 = Math.round(20 + half);
        for (let x = x0; x <= x1; x++) {
          let c = '#2f6a4a';
          if (x === x0 || x === x1) c = '#1f4a3a';
          else if (x < x0 + (x1 - x0) * 0.3) c = '#4f9a63';
          else if (x > x0 + (x1 - x0) * 0.78) c = '#26583f';
          if (y === t.bottom - 1) c = '#1b3f33';
          b.set(x, y, c);
        }
      }
      // brilho no topo da camada
      const ht = 2 + (t.half - 2) * 0.15;
      b.hline(Math.round(20 - ht) + 1, Math.round(20 + ht) - 1, t.top, '#7cc47a');
    }
    // enfeites simétricos
    const orn: readonly [number, number, string][] = [
      [15, 20, '#e05250'], [25, 22, '#ffd76a'], [13, 29, '#ffe8b2'],
      [27, 31, '#e05250'], [10, 38, '#ffd76a'], [30, 40, '#ffe8b2'],
      [8, 46, '#e05250'], [31, 47, '#ffd76a'], [20, 34, '#ffe8b2'],
    ];
    for (const [x, y, c] of orn) {
      rect(x, y, 2, 2, c);
      b.set(x, y, '#ffffff');
    }
    // presentes na base
    rect(3, 52, 10, 8, '#a82d42');
    rect(6, 51, 2, 9, '#e5c17b');
    rect(3, 54, 10, 1, '#e5c17b');
    rect(26, 51, 10, 9, '#e6b357');
    rect(30, 50, 2, 10, '#b33549');
    rect(26, 54, 10, 1, '#b33549');
  } else if (kind === 'gift') {
    b.shadow(20, 59, 9, 2, '#252c39', 0.2);
    rect(11, 49, 17, 11, '#bf3849');
    rect(11, 49, 17, 3, '#e35a58');
    rect(18, 49, 3, 11, '#efd1a0');
    rect(11, 54, 17, 2, '#efd1a0');
    rect(14, 46, 5, 3, '#e8b860');
    rect(21, 46, 5, 3, '#e8b860');
  } else if (kind === 'pumpkin') {
    b.shadow(20, 59, 11, 2, '#252c39', 0.2);
    rect(18, 41, 3, 6, '#557342');
    rect(11, 46, 18, 14, '#c56832');
    rect(8, 49, 24, 8, '#e18b39');
    rect(13, 46, 4, 13, '#f0a647');
    rect(23, 47, 3, 12, '#f0a647');
    rect(12, 50, 4, 3, '#523347');
    rect(24, 50, 4, 3, '#523347');
    rect(17, 56, 7, 2, '#523347');
    b.set(13, 51, '#ffd680');
    b.set(25, 51, '#ffd680');
    b.hline(18, 22, 56, '#ffd680');
  } else if (kind === 'ghost') {
    rect(15, 39, 10, 3, '#e0dae9');
    rect(12, 42, 16, 15, '#e0dae9');
    rect(14, 41, 11, 15, '#fff4ed');
    rect(10, 47, 4, 4, '#e0dae9');
    rect(26, 47, 4, 4, '#e0dae9');
    for (const x of [12, 18, 24]) rect(x, 56, 4, 3, '#e0dae9');
    rect(16, 46, 2, 3, '#574563');
    rect(23, 46, 2, 3, '#574563');
    rect(19, 51, 3, 2, '#574563');
  } else if (kind === 'wreath') {
    rect(12, 39, 16, 4, '#347653');
    rect(10, 43, 5, 10, '#245644');
    rect(25, 43, 5, 10, '#347653');
    rect(13, 53, 15, 4, '#245644');
    for (const [x, y] of [[14, 41], [26, 47], [12, 50], [23, 54]]) rect(x, y, 2, 2, '#e45c58');
    rect(15, 55, 4, 4, '#c93945');
    rect(21, 55, 4, 4, '#c93945');
    rect(19, 54, 2, 4, '#f07368');
  } else {
    rect(18, 51, 5, 6, '#47344f');
    rect(10, 50, 9, 4, '#47344f');
    rect(22, 50, 9, 4, '#47344f');
    rect(7, 48, 4, 4, '#47344f');
    rect(30, 48, 4, 4, '#47344f');
    rect(13, 53, 3, 3, '#47344f');
    rect(25, 53, 3, 3, '#47344f');
    b.set(19, 52, '#f5b95f');
    b.set(21, 52, '#f5b95f');
  }
  b.outline();
  return { buf: b, ax: 20, ay: 60 };
}
