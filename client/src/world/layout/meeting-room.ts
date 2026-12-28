// Sala de Reunião no núcleo (coluna 2 ao sul, layout completo): pixel art com mesa, quadro e 8 assentos.
// Usa apenas móveis/sprites já existentes e mantém o mesmo contrato de caminhabilidade das outras salas.
import { COL_W, ROOM_H, SOUTH_Y } from '../constants';
import { AreaBuilder } from './builder';
import { CORE_WALLS } from './core';
import type { AreaLayout } from './types';

export const MEETING_ROOM_ID = 'core:reuniao';

export function layoutMeetingRoom(): AreaLayout {
  const x = COL_W * 2;
  const wall = CORE_WALLS.lounge;
  const b = new AreaBuilder(MEETING_ROOM_ID, 'lounge', { x, y: SOUTH_Y, w: COL_W, h: ROOM_H });
  b.floor('wood', 0, 0, COL_W, ROOM_H, 761);
  b.rug(3.4, 3.8, 9.2, 5.2, '#4f6d8f', 762);
  // Parede norte com porta para o corredor (lx 7..9); parede sul externa e laterais.
  b.face(0.5, COL_W - 1, wall, [{ lx: 7, w: 2 }]);
  b.south(0.5, COL_W - 1, 11, { ...wall, exterior: true });
  b.cap(0, 0, 0.5, ROOM_H, wall);
  b.cap(COL_W - 0.5, 0, 0.5, ROOM_H, wall);
  b.walk(1, 2, COL_W - 2, 9);
  b.walk(7, 0, 2, 2);
  b.area.door = { x: x + 7, y: SOUTH_Y, w: 2, h: 2 };

  b.wall('door_frame', 8, undefined, { order: 0.05 });
  b.wall('sign', 5.5, undefined, { order: 0.3 });
  b.wall('whiteboard', 2.5, undefined, { order: 0.4 });
  b.wall('window', 10, undefined, { order: 0.35 });
  b.wall('clock', 14, undefined, { order: 0.5 });
  for (const lx of [1, 2, 3, 12, 13, 14]) b.furn('glass_partition', lx, 11, 'h', { order: 0.15 });
  b.furn('plant_tall', 1, 9, 'monstera', { order: 0.22 });
  b.furn('plant_tall', 14, 9, 'ficus', { order: 0.23 });

  // Mesa central 3x2 e oito assentos ao redor (3 norte, 3 sul, 1 oeste, 1 leste).
  b.furn('meeting_table', 6, 5, undefined, { order: 0.45 });
  const variants = ['black', 'blue', 'green', 'black', 'blue', 'green', 'black', 'blue'];
  b.seat('stool', 'office_chair', 6, 4, 'down', variants[0], { order: 0.6 });
  b.seat('stool', 'office_chair', 7, 4, 'down', variants[1], { order: 0.61 });
  b.seat('stool', 'office_chair', 8, 4, 'down', variants[2], { order: 0.62 });
  b.seat('stool', 'office_chair', 6, 7, 'up', variants[3], { order: 0.63 });
  b.seat('stool', 'office_chair', 7, 7, 'up', variants[4], { order: 0.64 });
  b.seat('stool', 'office_chair', 8, 7, 'up', variants[5], { order: 0.65 });
  b.seat('stool', 'office_chair', 5, 5, 'right', variants[6], { order: 0.66 });
  b.seat('stool', 'office_chair', 9, 5, 'left', variants[7], { order: 0.67 });
  return b.build();
}
