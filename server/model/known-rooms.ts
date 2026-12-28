// Salas que sempre ficam montadas: uma vez criada uma sala de projeto, ela continua listada no escritório mesmo
// quando nenhum agente está nela (por exemplo, o OpenCode só aparece trabalhando; quando o turno termina o
// personagem sai, mas a sala não é desmontada). Persistido em <dataDir>/office-rooms.json.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { log } from '../log';
import { errMsg } from '../log';
import { normalizeCwd } from './rooms';
import { tr } from '../../shared/i18n';

export interface KnownRoom {
  id: string;
  path: string;
  createdAt: number;
}

export class KnownRoomsStore {
  private rooms = new Map<string, KnownRoom>();

  /** `file` null = só em memória (testes). */
  constructor(private readonly file: string | null) {}

  load(): void {
    if (!this.file) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as { rooms?: unknown };
      const list = Array.isArray(j.rooms) ? j.rooms : [];
      for (const raw of list) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const r = raw as Record<string, unknown>;
        const path = typeof r.path === 'string' && r.path.trim() ? r.path.trim() : '';
        if (!path) continue;
        const id = normalizeCwd(typeof r.id === 'string' && r.id.trim() ? r.id : path);
        const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
        this.rooms.set(id, { id, path, createdAt });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn(tr('office-rooms.json ilegível ({0}); salas fixas ignoradas.', [errMsg(err)]));
      }
    }
  }

  list(): KnownRoom[] {
    return [...this.rooms.values()].map((r) => ({ ...r }));
  }

  /** Garante a sala na lista fixa. Devolve true se ela entrou agora. */
  keep(id: string, path: string, createdAt: number): boolean {
    const key = normalizeCwd(id);
    if (this.rooms.has(key)) return false;
    this.rooms.set(key, { id: key, path, createdAt });
    this.save();
    return true;
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ version: 1, rooms: [...this.rooms.values()] }, null, 2));
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      log.warn(tr('Não consegui gravar {0}: {1}', [this.file, errMsg(err)]));
    }
  }
}
