// Mantém o gateway dos Workers vivo mesmo quando o Tailscale sobe depois do painel.
// Sem isto, um boot em que o Tailscale ainda não tinha IPv4 deixava todos os Workers offline até reiniciar.
import { log, errMsg } from '../log';
import type { TailnetStatus } from '../tailnet/status';
import { startWorkerGateway, tailnetEndpoint, type WorkerGateway } from './gateway';
import type { GatewayStatus, WorkerManager } from './manager';

export interface GatewaySupervisorDeps {
  manager: WorkerManager;
  dataDir: string;
  tailnet: () => Promise<TailnetStatus>;
  /** Injetável nos testes; em produção usa o gateway real. */
  start?: typeof startWorkerGateway;
  now?: () => number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  checkMs?: number;
}

export interface GatewaySupervisor {
  /** Tenta religar na hora, zerando o backoff (usado pelo botão "Tentar novamente"). */
  retry(): Promise<void>;
  stop(): void;
}

const RETRY_BASE_MS = 15_000;
const RETRY_MAX_MS = 60_000;
const CHECK_MS = 60_000;

/** Tenta abrir o gateway, repete com backoff e religa se o servidor ou o endereço Tailscale mudar. */
export function superviseWorkerGateway(deps: GatewaySupervisorDeps): GatewaySupervisor {
  const start = deps.start ?? startWorkerGateway;
  const now = deps.now ?? Date.now;
  const retryBase = deps.retryBaseMs ?? RETRY_BASE_MS;
  const retryMax = deps.retryMaxMs ?? RETRY_MAX_MS;
  const checkMs = deps.checkMs ?? CHECK_MS;
  let gateway: WorkerGateway | undefined;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  let queuedRetry = false;

  const clear = () => { if (timer) { clearTimeout(timer); timer = undefined; } };
  const schedule = (fn: () => void, ms: number) => {
    clear();
    timer = setTimeout(fn, ms);
    timer.unref?.();
  };
  const closeGateway = async () => {
    const current = gateway; gateway = undefined;
    if (current) { try { await current.close(); } catch { /* já estava parado */ } }
  };
  const retryDelay = () => Math.min(retryMax, retryBase * 2 ** Math.min(Math.max(attempts - 1, 0), 4));
  const markDown = (message: string, nextRetryAt?: number) => deps.manager.setGateway({
    available: false, message, attempts, ...(nextRetryAt ? { nextRetryAt } : {}),
  } satisfies GatewayStatus);

  async function check(): Promise<void> {
    if (stopped) return;
    const current = gateway;
    if (!current || !current.server.listening) {
      await closeGateway();
      markDown('O gateway parou de escutar; religando.');
      schedule(() => { void attempt(); }, retryBase);
      return;
    }
    try {
      const endpoint = tailnetEndpoint(await deps.tailnet());
      if (endpoint && (endpoint.address !== current.address || endpoint.dnsName !== current.dnsName)) {
        log.warn(`Tailscale mudou para ${endpoint.address}; religando o FX Worker Gateway.`);
        await closeGateway();
        markDown('Tailscale mudou de endereço; religando o gateway.');
        schedule(() => { void attempt(); }, 1_000);
        return;
      }
    } catch { /* rede instável não derruba um gateway que está funcionando */ }
    schedule(() => { void check(); }, checkMs);
  }

  async function attempt(): Promise<void> {
    if (stopped || running) return;
    running = true;
    attempts += 1;
    try {
      const started = await start({ manager: deps.manager, dataDir: deps.dataDir, tailnet: deps.tailnet });
      if (stopped) { await started.close().catch(() => undefined); return; }
      gateway = started;
      deps.manager.setGateway({ available: true, url: started.status().url, attempts });
      log.info(`FX Worker Gateway ativo em ${started.status().url} (tentativa ${attempts}).`);
      log.clearOnce('worker-gateway');
      schedule(() => { void check(); }, checkMs);
    } catch (error) {
      if (stopped) return;
      const delay = retryDelay();
      markDown(errMsg(error), now() + delay);
      log.warnOnce('worker-gateway', `FX Worker Gateway indisponível (tentativa ${attempts}): ${errMsg(error)}. Nova tentativa em ${Math.round(delay / 1000)} s.`);
      schedule(() => { void attempt(); }, delay);
    } finally {
      running = false;
      if (queuedRetry && !stopped) {
        queuedRetry = false;
        attempts = 0;
        clear();
        void attempt();
      }
    }
  }

  async function retry(): Promise<void> {
    if (stopped) return;
    if (gateway?.server.listening) return;
    attempts = 0;
    clear();
    if (running) { queuedRetry = true; return; }
    await attempt();
  }

  void attempt();
  return {
    retry,
    stop: () => {
      stopped = true;
      clear();
      void closeGateway();
    },
  };
}
