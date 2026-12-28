// FX Share: pasta comum entre os PCs (SMB no SRV) para um agente entregar documentação a outro.
// Layout novo (v2): inbox/<PC>/<id>/manifest.json + arquivos (subpastas preservadas).
// Layout antigo: inbox/<PC>/<id>.json + arquivos soltos na caixa. Lê os dois e move para
// arquivo/AAAA-MM/<id>/ (ou arquivo/<id>.json no antigo) quando o destinatário confirma o recebimento.
// Não executa nada do que encontra: só lista, lê arquivos seguros e registra a entrega.
import { mkdir, readFile, readdir, rename, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// IP Tailscale do SRV: nome alternativo com credencial propria, separado de \\SERVIDOR (File Server/SERVIDOR 1/2).
export const SHARE_DEFAULT_ROOT = '\\\\SERVIDOR\\FX-Share';
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
// Limite de segurança contra manifesto patológico; muito acima dos envios reais (projetos de ~800 arquivos).
const MAX_FILES = 10_000;
/** Itens de arquivo devolvidos no snapshot; o restante é paginado por listFilesPage. */
const SNAPSHOT_FILES = 200;
const MAX_DELIVERIES = 200;
// Limite apenas para o visualizador do painel; o helper entrega arquivos maiores direto na pasta.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MANIFEST_NAME = 'manifest.json';

export interface SharePeer {
  pc: string;
  agent?: string;
  project?: string;
}

export interface ShareDelivery {
  id: string;
  from: SharePeer;
  to: SharePeer;
  message?: string;
  files: string[];
  /** Total de arquivos válidos no manifesto (pode ser maior que `files.length` se truncado). */
  totalFiles: number;
  truncated?: boolean;
  createdAt: number;
  status: 'pending' | 'received';
  /** Caminho absoluto do manifesto (nunca devolvido ao navegador). */
  manifestPath: string;
}

/** Entrega como o navegador recebe: sem o caminho absoluto/SMB do manifesto. */
export type ShareDeliveryPublic = Omit<ShareDelivery, 'manifestPath'>;

export interface ShareSnapshot {
  available: boolean;
  root: string;
  error?: string;
  deliveries: ShareDeliveryPublic[];
}

type Json = Record<string, unknown>;
const rec = (value: unknown): Json | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
const clean = (value: unknown, max = 200): string => typeof value === 'string' ? value.trim().slice(0, max) : '';

// Identificadores usados como componentes de caminho nunca podem conter separadores.
function safeComponent(value: string): boolean {
  return !!value && value !== '.' && value !== '..' && !/[\\/\u0000-\u001f<>:"|?*]/.test(value) && !/[. ]$/.test(value);
}

function peer(raw: unknown, fallbackPc: string): SharePeer {
  if (typeof raw === 'string') return { pc: clean(raw, 80) || fallbackPc };
  const value = rec(raw);
  if (!value) return { pc: fallbackPc };
  const pc = clean(value.pc, 80) || clean(value.computador, 80) || fallbackPc;
  const agent = clean(value.agente ?? value.agent, 120);
  const project = clean(value.projeto ?? value.project, 2_000);
  return { pc, ...(agent ? { agent } : {}), ...(project ? { project } : {}) };
}

function createdAt(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return at;
  }
  return fallback;
}

function within(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..');
}

function safeFileName(value: string): string | undefined {
  const name = value.replaceAll('\\', '/').split('/').filter(Boolean).at(-1);
  if (!name || name === '.' || name === '..' || /[\u0000-\u001f<>:"|?*]/.test(name)) return undefined;
  return name.slice(0, 240);
}

// Caminho relativo seguro dentro da pasta da entrega (subpastas permitidas, sem escapar dela).
function safeRelPath(value: string): string | undefined {
  const normalized = value.replaceAll('\\', '/').replace(/^\.\/+/, '');
  if (!normalized || normalized.length > 500) return undefined;
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[\u0000-\u001f<>:"|?*]/.test(part) || /[. ]$/.test(part)) return undefined;
  }
  return parts.join('/');
}

function manifestFile(value: unknown): string | undefined {
  if (typeof value === 'string') return safeFileName(value);
  const entry = rec(value);
  if (!entry) return undefined;
  // v2 guarda { caminho, tamanho, sha256 }; aceita também o formato antigo (arquivos como quebra de segurança).
  const rel = entry.caminho ?? entry.path ?? entry.arquivo;
  return rel === undefined ? undefined : safeFileName(String(rel));
}

function isV2Manifest(manifestPath: string): boolean {
  return basename(manifestPath).toLowerCase() === MANIFEST_NAME;
}

function parseManifest(raw: unknown, manifestPath: string, fallbackPc: string, fallbackAt: number): ShareDelivery | undefined {
  const value = rec(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120) || (isV2Manifest(manifestPath) ? basename(dirname(manifestPath)) : basename(manifestPath, extname(manifestPath)));
  if (!safeComponent(id)) return undefined;
  const from = peer(value.de ?? value.from ?? value.origem, fallbackPc);
  const to = peer(value.para ?? value.to ?? value.destino, '');
  if (!to.pc) return undefined;
  const rawFiles = value.arquivos ?? value.files;
  const allFiles = Array.isArray(rawFiles)
    ? rawFiles.flatMap((item): string[] => {
      const recItem = rec(item);
      if (recItem && typeof recItem.caminho === 'string') {
        const rel = safeRelPath(clean(recItem.caminho, 500));
        return rel ? [rel] : [];
      }
      const name = manifestFile(item);
      return name ? [name] : [];
    })
    : [];
  const files = allFiles.slice(0, MAX_FILES);
  const message = clean(value.mensagem ?? value.message, 4_000);
  const status = value.status === 'received' ? 'received' : 'pending';
  return {
    id,
    from,
    to,
    ...(message ? { message } : {}),
    files,
    totalFiles: allFiles.length,
    ...(allFiles.length > files.length ? { truncated: true } : {}),
    createdAt: createdAt(value.criadoEm ?? value.createdAt, fallbackAt),
    status,
    manifestPath,
  };
}

export class ShareStore {
  readonly root: string;
  constructor(root = process.env.FX_SHARE_DIR || SHARE_DEFAULT_ROOT) {
    this.root = resolve(root);
  }

  private inbox(): string { return join(this.root, 'inbox'); }
  private archive(): string { return join(this.root, 'arquivo'); }

  async snapshot(): Promise<ShareSnapshot> {
    try {
      if (!(await stat(this.root)).isDirectory()) throw new Error('pasta compartilhada indisponível');
      const deliveries = [...await this.readInbox(), ...await this.readArchive()]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_DELIVERIES)
        .map(({ manifestPath: _manifestPath, ...delivery }): ShareDeliveryPublic => {
          const files = delivery.files.slice(0, SNAPSHOT_FILES);
          return {
            ...delivery,
            files,
            ...(delivery.totalFiles > files.length || delivery.truncated ? { truncated: true } : { truncated: false }),
          };
        });
      return { available: true, root: this.root, deliveries };
    } catch (error) {
      return { available: false, root: this.root, error: error instanceof Error ? error.message : 'não foi possível ler a pasta compartilhada', deliveries: [] };
    }
  }

  private async readDelivery(manifestPath: string, fallbackPc: string): Promise<ShareDelivery | undefined> {
    try {
      const info = await stat(manifestPath);
      if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) return undefined;
      return parseManifest(JSON.parse(await readFile(manifestPath, 'utf8')), manifestPath, fallbackPc, info.mtimeMs);
    } catch {
      // Manifesto inválido, entrega ainda em _tmp/ ou removido no meio: ignora e segue.
      return undefined;
    }
  }

  private async readInbox(): Promise<ShareDelivery[]> {
    const out: ShareDelivery[] = [];
    let pcs;
    try { pcs = await readdir(this.inbox(), { withFileTypes: true }); } catch { return out; }
    for (const pc of pcs) {
      if (!pc.isDirectory()) continue;
      const dir = join(this.inbox(), pc.name);
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          // v2: pasta da entrega com manifest.json; sem manifesto = incompleta, ignora.
          const delivery = await this.readDelivery(join(dir, entry.name, MANIFEST_NAME), pc.name);
          if (delivery) out.push(delivery);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
          // Formato antigo: manifesto solto na caixa do PC.
          const delivery = await this.readDelivery(join(dir, entry.name), pc.name);
          if (delivery) out.push(delivery);
        }
      }
    }
    return out;
  }

  private async readArchive(): Promise<ShareDelivery[]> {
    const out: ShareDelivery[] = [];
    let entries;
    try { entries = await readdir(this.archive(), { withFileTypes: true }); } catch { return out; }
    const push = (delivery: ShareDelivery | undefined) => { if (delivery) out.push({ ...delivery, status: 'received' }); };
    for (const entry of entries) {
      if (entry.isFile()) {
        if (entry.name.toLowerCase().endsWith('.json')) push(await this.readDelivery(join(this.archive(), entry.name), ''));
        continue;
      }
      if (!entry.isDirectory()) continue;
      const dir = join(this.archive(), entry.name);
      // v2: arquivo/<AAAA-MM>/<id>/manifest.json; aceita também <id>/manifest.json direto.
      const direct = await this.readDelivery(join(dir, MANIFEST_NAME), '');
      if (direct) { push(direct); continue; }
      let children;
      try { children = await readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const child of children) {
        if (!child.isDirectory()) continue;
        push(await this.readDelivery(join(dir, child.name, MANIFEST_NAME), ''));
      }
    }
    return out;
  }

  async markReceived(id: string): Promise<boolean> {
    if (!safeComponent(id)) return false;
    const found = (await this.readInbox()).find((item) => item.id === id);
    if (!found || found.status === 'received') return false;
    if (isV2Manifest(found.manifestPath)) {
      // v2: move a pasta inteira da entrega (manifesto + arquivos) para arquivo/AAAA-MM/<id>.
      const source = dirname(found.manifestPath);
      if (!within(this.inbox(), source)) return false;
      const month = new Date().toISOString().slice(0, 7);
      const monthDir = join(this.archive(), month);
      const target = join(monthDir, id);
      if (!within(this.root, target)) return false;
      await mkdir(monthDir, { recursive: true });
      await rename(source, target).catch(async () => {
        await rename(source, join(monthDir, `${id}-${Date.now()}`));
      });
      return true;
    }
    const target = join(this.archive(), `${found.id}.json`);
    if (!within(this.root, target)) return false;
    await mkdir(this.archive(), { recursive: true });
    await rename(found.manifestPath, target).catch(async () => {
      // Se o arquivo já existe no arquivo, substitui com um sufixo de tempo.
      await rename(found.manifestPath, join(this.archive(), `${found.id}-${Date.now()}.json`));
    });
    return true;
  }

  /** Página da lista completa de arquivos de uma entrega (o snapshot traz só os primeiros 200). */
  async listFilesPage(id: string, offset: number, limit: number): Promise<{ files: string[]; totalFiles: number; offset: number } | { error: string; status: number }> {
    const found = [...await this.readInbox(), ...await this.readArchive()].find((item) => item.id === id);
    if (!found) return { error: 'entrega não encontrada', status: 404 };
    const start = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
    const size = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.trunc(limit))) : SNAPSHOT_FILES;
    return { files: found.files.slice(start, start + size), totalFiles: found.totalFiles, offset: start };
  }

  /** Lê um arquivo citado no manifesto, sempre dentro da pasta compartilhada. */
  async file(id: string, index: number): Promise<{ data: Buffer; name: string; type: string } | { error: string; status: number }> {
    const found = [...await this.readInbox(), ...await this.readArchive()].find((item) => item.id === id);
    if (!found) return { error: 'entrega não encontrada', status: 404 };
    const name = found.files[index];
    if (!name) return { error: 'arquivo não listado', status: 404 };
    const base = deliveryBase(this, found);
    if (!base) return { error: 'destino inválido', status: 403 };
    const path = join(base, name);
    if (!within(base, path) || !within(this.root, path)) return { error: 'caminho fora da pasta compartilhada', status: 403 };
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) return { error: 'arquivo grande demais ou inválido', status: 413 };
      return { data: await readFile(path), name, type: mimeOf(name) };
    } catch {
      return { error: 'arquivo não encontrado', status: 404 };
    }
  }
}

// Pasta base dos arquivos de uma entrega: v2 usa a pasta do próprio manifesto; o formato antigo
// arquivado mantém os arquivos soltos na caixa do destino.
function deliveryBase(store: ShareStore, found: ShareDelivery): string | undefined {
  if (isV2Manifest(found.manifestPath)) return dirname(found.manifestPath);
  if (found.status === 'received') {
    if (!safeComponent(found.to.pc)) return undefined;
    return join(store.root, 'inbox', found.to.pc);
  }
  return dirname(found.manifestPath);
}

function mimeOf(name: string): string {
  switch (extname(name).toLowerCase()) {
    case '.md': case '.markdown': return 'text/markdown; charset=utf-8';
    case '.txt': case '.log': return 'text/plain; charset=utf-8';
    case '.json': return 'application/json; charset=utf-8';
    case '.csv': return 'text/csv; charset=utf-8';
    case '.pdf': return 'application/pdf';
    case '.png': return 'image/png';
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.gif': return 'image/gif';
    case '.webp': return 'image/webp';
    case '.xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case '.xls': return 'application/vnd.ms-excel';
    case '.docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    default: return 'application/octet-stream';
  }
}
