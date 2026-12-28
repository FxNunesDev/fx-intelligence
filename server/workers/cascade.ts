// Atualização em cascata dos FX Workers: o Notebook é a origem da verdade.
// Sempre que a versão empacotada aqui (FX_WORKER_VERSION) fica à frente da versão de um Worker
// online e ocioso, o Worker recebe o pacote automaticamente. Tarefas ativas nunca são interrompidas:
// a cascata tenta de novo no próximo ciclo. Regra permanente registrada em AGENTS.md e docs.
import type { WorkerManager } from './manager';

export interface WorkerCascadeOptions {
  manager: WorkerManager;
  payload: () => Record<string, unknown>;
  intervalMs?: number;
  initialDelayMs?: number;
  info?: (message: string) => void;
  warn?: (message: string) => void;
}

export interface WorkerCascadeHandle {
  /** Executa um ciclo agora (usado nos testes e no botão manual). */
  tick(): Promise<void>;
  stop(): void;
}

export function startWorkerCascade(opts: WorkerCascadeOptions): WorkerCascadeHandle {
  const intervalMs = Math.max(5_000, opts.intervalMs ?? 60_000);
  const initialDelayMs = Math.max(0, opts.initialDelayMs ?? 15_000);
  let stopped = false;
  let running = false;
  const logged = new Set<string>();

  const tick = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      const latest = opts.manager.latestVersion();
      // O Worker recusa a atualização se tiver sessão/tarefa ativa; o painel tenta e repete no próximo ciclo.
      const eligible = opts.manager.list().filter((worker) => worker.status === 'online' && worker.version !== latest);
      if (!eligible.length) return;
      const payload = opts.payload();
      await Promise.allSettled(eligible.map(async (worker) => {
        try {
          const result = await opts.manager.update(worker.id, payload);
          const key = `${worker.id}:${worker.version}:${latest}`;
          if (result.ok === true) {
            if (result.alreadyUpdated === true) return;
            if (!logged.has(`ok:${key}`)) {
              logged.add(`ok:${key}`);
              opts.info?.(`Atualização em cascata: ${worker.name} (${worker.version}) recebendo ${latest}.`);
            }
            return;
          }
          const error = typeof result.error === 'string' ? result.error : 'falha desconhecida';
          if (!logged.has(`fail:${key}`)) {
            logged.add(`fail:${key}`);
            opts.warn?.(`Atualização em cascata de ${worker.name} (${worker.version} → ${latest}) adiada: ${error}`);
          }
        } catch (error) {
          opts.warn?.(`Atualização em cascata de ${worker.name} falhou: ${error instanceof Error ? error.message : String(error)}`);
        }
      }));
    } finally {
      running = false;
    }
  };

  const initial = setTimeout(() => { void tick(); }, initialDelayMs);
  initial.unref?.();
  const timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref?.();

  return {
    tick,
    stop(): void {
      stopped = true;
      clearTimeout(initial);
      clearInterval(timer);
    },
  };
}
