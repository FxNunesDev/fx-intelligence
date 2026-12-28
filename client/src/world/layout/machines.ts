// Planta do FX: cada sala central representa um computador da rede de trabalho.
import type { WallStyle } from '../../art/api';
import { COL_W, NORTH_Y, ROOM_H, SOUTH_Y, TILE } from '../constants';
import { AreaBuilder, SEATED_SORT_BIAS } from './builder';
import { CAFE_ID, ELEVATOR_CX, LOUNGE_ID, RECEPTION_ID, RESTROOM_ID, SOCIAL_LOUNGE_ID } from './core';
import type { AreaLayout } from './types';

const wall: WallStyle = { base: '#e6e9e8', trim: '#80929b', pattern: 'plain' };
const glass: WallStyle = { base: '#cfe6f0', trim: '#9fb9c6', pattern: 'glass' };

function desks(b: AreaBuilder, columns: readonly number[], y = 5): void {
  columns.forEach((x, rank) => {
    const desk = b.furn('desk', x, y, rank % 2 ? 'white' : 'wood', { order: 0.42 + rank * 0.02 });
    b.seat('desk', 'office_chair', x, y + 1, 'up', rank % 2 ? 'blue' : 'black', {
      dx: TILE / 2, deskId: desk, rank, side: 'S', order: 0.58 + rank * 0.02,
    });
  });
}

function shell(b: AreaBuilder, id: string, kind: 'reception' | 'restroom' | 'cafe' | 'lounge', x: number, y: number, seed: number, w = COL_W): void {
  const south = y === SOUTH_Y;
  b.floor(kind === 'lounge' ? 'wood' : 'tile_check', 0, 0, w, 12, seed);
  // Salas ao sul têm a porta na face norte (virada para o corredor): recorta o vão.
  if (south) b.face(0.5, w - 1, wall, [{ lx: 7, w: 2 }]);
  else b.face(0.5, w - 1, wall);
  b.cap(0, 0, 0.5, 12, wall);
  b.cap(w - 0.5, 0, 0.5, 12, wall);
  // Sala ao norte abre para o corredor pela faixa do vidro (linha 11) e usa a
  // última coluna (assentos na borda leste): o caminho precisa cobrir os dois,
  // senão a sala fica selada e os assentos da borda viram ilhas. Ao sul, a porta é no topo.
  b.walk(1, 2, south ? w - 2 : w - 1, south ? 9 : 10);
  if (kind === 'reception') {
    b.rug(1.5, 3.2, 12.5, 5.4, '#dce8e5', seed + 1);
    ELEVATOR_CX.forEach((cx, i) => {
      b.wall('elevator', cx, undefined, { order: 0.2 + i * 0.1 });
      const lx = Math.floor(cx - 0.5);
      b.spot('elevator', lx, 2, 'up', { x: b.px(cx), y: b.py(2) + 2, group: `elevator:${i}` });
    });
  } else {
    b.south(0.5, w - 1, 11, { ...wall, exterior: true });
    b.walk(7, 0, 2, 2);
    b.area.door = { x: x + 7, y: SOUTH_Y, w: 2, h: 2 };
  }
  // Entrada ampla com vidro e detalhe de escritório.
  for (const lx of [1, 2, 3, 12, 13, 14]) b.furn('glass_partition', lx, 11, 'h', { order: 0.15 });
  if (kind !== 'reception') {
    b.wall('window', 5, undefined, { order: 0.35 });
    b.wall('window', 10, undefined, { order: 0.36 });
  }
  b.wall('clock', 14, undefined, { order: 0.5 });
  b.furn('plant_tall', 1, 9, 'monstera', { order: 0.22 });
  b.furn('plant_tall', 14, 9, 'ficus', { order: 0.23 });
  if (south && kind !== 'reception') {
    // Batente na passagem e lousa fora do vão da porta.
    b.wall('door_frame', 8, undefined, { order: 0.05 });
    b.wall('whiteboard', 2.5, undefined, { order: 0.4 });
  } else {
    b.wall('whiteboard', 7.5, undefined, { order: 0.4 });
  }
  void id;
}

/** Recepção: notebook central que hospeda o FX Intelligence. */
export function layoutNotebook(): AreaLayout {
  const b = new AreaBuilder(RECEPTION_ID, 'reception', { x: 0, y: NORTH_Y, w: COL_W, h: ROOM_H });
  shell(b, RECEPTION_ID, 'reception', 0, NORTH_Y, 701);
  desks(b, [1, 6, 11]);
  // Longe dos tiles dos elevadores (lx 2 e 6 na linha 2) e do caminho diagonal de
  // quem sai deles: estante sobre o elevador bloquearia a chegada e a passagem.
  b.furn('bookshelf', 10, 2, undefined, { order: 0.3 });
  b.furn('filing_cabinet', 12, 2, undefined, { order: 0.31 });
  b.furn('printer', 10, 9, undefined, { order: 0.5 });
  b.spot('talk', 8, 9, 'right', { group: 'talk:notebook' });
  b.spot('talk', 9, 9, 'left', { group: 'talk:notebook' });
  return b.build();
}

/** Banheiros: sala de trabalho do PC Escritorio. */
export function layoutBilling(): AreaLayout {
  const b = new AreaBuilder(RESTROOM_ID, 'restroom', { x: 0, y: SOUTH_Y, w: COL_W, h: ROOM_H });
  shell(b, RESTROOM_ID, 'restroom', 0, SOUTH_Y, 711);
  b.rug(1.5, 3.2, 12.5, 5.2, '#54728e', 712);
  desks(b, [2, 7, 12]);
  // Entre a janela (cx 10) e o relógio (cx 14), no lugar do arquivo: estante alta
  // sobre a lousa/janelas/batente (cx 2.5/5/8) os esconderia.
  b.furn('bookshelf', 11, 2, undefined, { order: 0.3 });
  b.furn('filing_cabinet', 14, 2, undefined, { order: 0.31 });
  b.furn('printer', 10, 9, undefined, { order: 0.5 });
  return b.build();
}

/** Copa: sala do servidor SERVIDOR, com armários e estações de operação. */
export function layoutServer(): AreaLayout {
  const b = new AreaBuilder(CAFE_ID, 'cafe', { x: COL_W, y: NORTH_Y, w: COL_W, h: ROOM_H });
  shell(b, CAFE_ID, 'cafe', COL_W, NORTH_Y, 721);
  b.rug(1.5, 3.2, 12.5, 5.2, '#53677b', 722);
  desks(b, [2, 7, 12]);
  // Armários fechados e estantes representam o rack e a infraestrutura do servidor.
  b.furn('filing_cabinet', 1, 2, undefined, { order: 0.3 });
  b.furn('binder_shelf', 3, 2, undefined, { order: 0.31 });
  b.furn('bookshelf', 11, 2, undefined, { order: 0.32 });
  b.furn('printer', 10, 9, undefined, { order: 0.5 });
  b.spot('talk', 5, 9, 'right', { group: 'talk:server' });
  b.spot('talk', 6, 9, 'left', { group: 'talk:server' });
  return b.build();
}

/** Terceira sala: estação PC-REMOTO. */
export function layoutWin10(): AreaLayout {
  const b = new AreaBuilder(LOUNGE_ID, 'lounge', { x: COL_W, y: SOUTH_Y, w: COL_W, h: ROOM_H });
  shell(b, LOUNGE_ID, 'lounge', COL_W, SOUTH_Y, 731);
  b.rug(1.5, 3.2, 12.5, 5.2, '#475d78', 732);
  desks(b, [2, 7, 12]);
  // Entre a janela (cx 10) e o relógio (cx 14), no lugar do arquivo: estante alta
  // sobre a lousa/janelas/batente (cx 2.5/5/8) os esconderia.
  b.furn('bookshelf', 11, 2, undefined, { order: 0.3 });
  b.furn('filing_cabinet', 14, 2, undefined, { order: 0.31 });
  b.furn('printer', 10, 9, undefined, { order: 0.5 });
  return b.build();
}

/** Lounge compartilhado: zona de café à esquerda e zona de sofás/TV à direita. */
export function layoutSocialLounge(): AreaLayout {
  const x = COL_W * 2;
  const w = COL_W;
  const b = new AreaBuilder(SOCIAL_LOUNGE_ID, 'lounge', { x, y: NORTH_Y, w, h: ROOM_H });
  shell(b, SOCIAL_LOUNGE_ID, 'lounge', x, NORTH_Y, 741, w);
  // Sem a janela do canto da TV nem a lousa onde ficam bebedouro/estante altos.
  b.area.wallItems = b.area.wallItems.filter(
    (item) => !(item.kind === 'window' && item.cx === b.px(10)) && !(item.kind === 'whiteboard' && item.cx === b.px(7.5)),
  );
  b.rug(1.5, 3.3, 6.2, 5.2, '#bd9563', 742);
  b.rug(8.2, 3.3, 6.5, 5.2, '#536d85', 743);
  // Café e conversa à esquerda, inspirado na Copa, mas dentro do Lounge.
  const coffee = b.furn('coffee_machine', 1, 2, undefined, { order: 0.27 });
  b.spot('coffee', 1, 3, 'up', { dy: -3, furnitureId: coffee });
  // Bebedouro fora da janela da face norte (cx 5) e da lousa (cx 7.5).
  b.furn('water_cooler', 6, 2, undefined, { order: 0.28 });
  b.spot('water', 6, 3, 'up', { dy: -3 });
  for (const [ly, i] of [[5, 0], [8, 1]] as const) {
    b.furn('cafe_table', 3, ly, undefined, { order: 0.7 + i * 0.03 });
    b.seat('cafe_seat', 'cafe_chair', 2, ly, 'right', 'right', { order: 0.72 + i * 0.03 });
    b.seat('cafe_seat', 'cafe_chair', 5, ly, 'left', 'left', { order: 0.73 + i * 0.03 });
  }
  // A área de TV fica separada à direita; o sofá e as poltronas ficam de frente para a tela.
  b.wall('tv', 12.2, undefined, { order: 0.4 });
  const sofa = b.furn('sofa', 9, 6, 'up', { order: 0.5 });
  for (let i = 0; i < 3; i++) b.seat('sofa', 'sofa', 9 + i, 6, 'up', 'up', { noFurniture: true, furnitureId: sofa, order: 0.56 + i * 0.01 });
  // Ping-pong entre a TV e os sofás (jogadores nas pontas oeste/leste, torcida ao norte).
  b.furn('pingpong_table', 11, 4, undefined, { order: 0.4 });
  const ppY = b.py(5) + 5;
  const ppSort = b.py(6) + SEATED_SORT_BIAS;
  b.spot('pingpong', 10, 4, 'right', { x: b.px(11) - 8, y: ppY, group: 'pingpong', sortY: ppSort });
  b.spot('pingpong', 14, 4, 'left', { x: b.px(14) + 8, y: ppY, group: 'pingpong', sortY: ppSort });
  b.spot('watch', 11, 3, 'down', { group: 'watch:pingpong', dx: 2 });
  b.spot('watch', 13, 3, 'down', { group: 'watch:pingpong', dx: -2 });
  const secondSofa = b.furn('sofa', 12, 6, 'up', { order: 0.51 });
  for (let i = 0; i < 3; i++) b.seat('sofa', 'sofa', 12 + i, 6, 'up', 'up', { noFurniture: true, furnitureId: secondSofa, order: 0.59 + i * 0.01 });
  b.seat('armchair', 'armchair', 9, 4, 'right', 'right', { order: 0.55 });
  b.seat('armchair', 'armchair', 15, 7, 'left', 'left', { order: 0.57 });
  b.furn('coffee_table', 10, 8, undefined, { order: 0.46 });
  // Ampliação do Lounge: terceiro sofá de frente para a TV, mais poltronas e mesa extra.
  const thirdSofa = b.furn('sofa', 11, 9, 'up', { order: 0.52 });
  for (let i = 0; i < 3; i++) b.seat('sofa', 'sofa', 11 + i, 9, 'up', 'up', { noFurniture: true, furnitureId: thirdSofa, order: 0.64 + i * 0.01 });
  b.seat('armchair', 'armchair', 15, 9, 'left', 'left', { order: 0.62 });
  b.seat('armchair', 'armchair', 8, 7, 'right', 'right', { order: 0.54 });
  b.furn('coffee_table', 13, 7, undefined, { order: 0.47 });
  b.seat('beanbag', 'beanbag', 15, 5, 'left', 'orange', { order: 0.63 });
  b.seat('beanbag', 'beanbag', 6, 10, 'up', 'green', { order: 0.63 });
  b.seat('beanbag', 'beanbag', 7, 9, 'down', 'blue', { order: 0.62 });
  b.furn('bookshelf', 7, 2, undefined, { order: 0.3 });
  b.furn('plant_tall', 15, 3, 'monstera', { order: 0.4 });
  // Janelas 5 e 10 já vêm do shell (a 10 é filtrada acima, onde fica a TV): nada de duplicar.
  b.spot('talk', 8, 9, 'right', { group: 'talk:shared-lounge' });
  b.spot('talk', 9, 9, 'left', { group: 'talk:shared-lounge' });
  return b.build();
}

