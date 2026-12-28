// Inventário local do Tailscale. Só executa `tailscale status --json`; nunca altera a rede nem executa comandos nos peers.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface TailnetNode {
  id: string;
  name: string;
  dnsName?: string;
  os?: string;
  online: boolean;
  addresses: string[];
  self?: true;
}

export interface TailnetStatus {
  available: boolean;
  state: 'running' | 'stopped' | 'unavailable' | 'access-denied';
  self?: TailnetNode;
  peers: TailnetNode[];
  checkedAt: number;
  message?: string;
}

function nodeFrom(id: string, value: Record<string, unknown>, self = false): TailnetNode | undefined {
  const name = typeof value.HostName === 'string' ? value.HostName : '';
  if (!name) return undefined;
  const ips = Array.isArray(value.TailscaleIPs) ? value.TailscaleIPs.filter((ip): ip is string => typeof ip === 'string' && ip.length < 64) : [];
  const dnsName = typeof value.DNSName === 'string' ? value.DNSName.replace(/\.$/, '') : undefined;
  return {
    id: id || name.toLowerCase(),
    name,
    ...(dnsName ? { dnsName } : {}),
    ...(typeof value.OS === 'string' ? { os: value.OS } : {}),
    online: self || value.Online === true,
    addresses: ips,
    ...(self ? { self: true as const } : {}),
  };
}

/** Consulta em demanda para não manter processos de background nem persistir inventário de rede. */
export async function readTailnetStatus(): Promise<TailnetStatus> {
  const checkedAt = Date.now();
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], {
      windowsHide: true,
      timeout: 4_000,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
    });
    const data = JSON.parse(stdout) as { BackendState?: unknown; Self?: Record<string, unknown>; Peer?: Record<string, Record<string, unknown>> };
    const self = data.Self ? nodeFrom('self', data.Self, true) : undefined;
    const peers = Object.entries(data.Peer ?? {})
      .map(([id, value]) => nodeFrom(id, value))
      .filter((peer): peer is TailnetNode => !!peer)
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    const running = data.BackendState === 'Running';
    return { available: running, state: running ? 'running' : 'stopped', ...(self ? { self } : {}), peers, checkedAt, ...(!running ? { message: 'O Tailscale está instalado, mas não está conectado.' } : {}) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const denied = code === 'EACCES' || code === 'EPERM' || /access is denied/i.test(String((error as Error).message));
    return {
      available: false,
      state: denied ? 'access-denied' : 'unavailable',
      peers: [],
      checkedAt,
      message: denied ? 'O Windows negou ao FX acesso de leitura ao serviço local do Tailscale.' : 'Não foi possível consultar o Tailscale neste computador.',
    };
  }
}
