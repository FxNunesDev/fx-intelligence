// Piloto supervisionado FXROTINA_HOST_ROTINA_30MIN.
// Usa diretório temporário: nenhum critério é ativado em produção e nenhuma tarefa é executada.
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationCollectorPayload, AutomationRawTask } from '../../shared/automations';
import { AutomationManager } from './manager';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function workspace(): Promise<{ root: string; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'job-evidence-pilot-'));
  roots.push(root);
  return { root, file: join(root, 'automations.json') };
}

function payload(tasks: AutomationRawTask[]): AutomationCollectorPayload {
  return { ok: true, mode: 'full', complete: true, tasks };
}

function jobEvidenceTask(root: string, now: number): AutomationRawTask {
  return {
    taskName: 'FXROTINA_HOST_ROTINA_30MIN',
    taskPath: '\\',
    description: 'FXROTINA:HOST - coleta ROTINA e atualização completa a cada 1 hora, dias úteis, 07:30-18:30; execução oculta.',
    author: 'Usuario',
    state: 'Ready',
    enabled: true,
    lastRunAt: now - 60_000,
    lastResultCode: 20,
    missedRuns: 0,
    actions: [{
      execute: join(root, '.venv', 'Scripts', 'pythonw.exe'),
      workingDirectory: root,
    }],
    triggers: [{ kind: 'weekly', enabled: true, startBoundary: '2026-10-08T07:30:00-03:00', interval: 'PT1H', duration: 'PT11H', daysOfWeek: 62 }],
  };
}

async function writeFresh(root: string, relative: string, bytes: number, now: number): Promise<string> {
  const path = join(root, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, 'x'.repeat(bytes), 'utf8');
  const at = new Date(now - 5 * 60_000);
  await utimes(path, at, at);
  return path;
}

describe('piloto FXROTINA_HOST_ROTINA_30MIN (temporário, sem produção)', () => {
  it.runIf(process.platform === 'win32')('valida raízes autorizadas e recusa caminho fora/UNC', async () => {
    const { root, file } = await workspace();
    const now = Date.now();
    const manager = new AutomationManager({ file, collectLocal: async () => payload([jobEvidenceTask(root, now)]), now: () => now });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    const detail = manager.taskDetail(id)!;
    expect(detail.allowedRoots).toContain(root);
    expect(detail.allowedRoots.some((entry) => entry.toLowerCase().endsWith('\\scripts'))).toBe(true);
    expect(manager.addCriterion(id, { path: '..\\fora.json' }).ok).toBe(false);
    expect(manager.addCriterion(id, { path: '\\\\servidor\\share\\fiscal.json' }).ok).toBe(false);
    expect(manager.addCriterion(id, { path: join(dirname(root), 'fora.json') }).ok).toBe(false);
  });

  it('critérios desabilitados não coletam evidência nem produzem sucesso', async () => {
    const { root, file } = await workspace();
    const now = Date.now();
    const stat = vi.fn(async () => []);
    const manager = new AutomationManager({ file, collectLocal: async () => payload([jobEvidenceTask(root, now)]), now: () => now, statLocalEvidence: stat });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    await writeFresh(root, 'rotina\\controle\\operacao_real\\FISCAL_SIGMA.json', 60_000, now);
    await writeFresh(root, 'rotina\\controle\\STATUS_AGENDADOR_ROTINA.json', 128, now);
    expect(manager.addCriterion(id, {
      label: 'Snapshot fiscal Sigma (existência/tamanho/idade; não comprova sucesso de negócio)',
      path: 'rotina\\controle\\operacao_real\\FISCAL_SIGMA.json', minSizeBytes: 50_000, maxAgeMinutes: 4320, enabled: false,
    })).toMatchObject({ ok: true, criterion: { enabled: false } });
    expect(manager.addCriterion(id, {
      label: 'Status do ciclo do agendador ROTINA (evidência de ciclo, não de sucesso)',
      path: 'rotina\\controle\\STATUS_AGENDADOR_ROTINA.json', minSizeBytes: 64, maxAgeMinutes: 4320, enabled: false,
    })).toMatchObject({ ok: true, criterion: { enabled: false } });
    await manager.verifyTask(id);
    const snap = manager.snapshot();
    expect(stat).not.toHaveBeenCalled();
    expect(snap.tasks[0]).toMatchObject({
      technicalStatus: 'error',
      businessStatus: 'unknown',
      businessReason: 'no-criteria',
      criteriaCount: 2,
    });
    expect(snap.summary.businessVerified).toBe(0);
    expect(manager.taskDetail(id)!.criteria.every((criterion) => criterion.enabled === false)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('em cópia temporária: ausente falha, vencida expira e acesso negado mantém não verificado', async () => {
    const { root, file } = await workspace();
    const now = Date.now();
    const manager = new AutomationManager({ file, collectLocal: async () => payload([jobEvidenceTask(root, now)]), now: () => now });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    const fiscal = 'rotina\\controle\\operacao_real\\FISCAL_SIGMA.json';
    const status = 'rotina\\controle\\STATUS_AGENDADOR_ROTINA.json';
    const c1 = manager.addCriterion(id, { path: fiscal, minSizeBytes: 100, maxAgeMinutes: 4320, enabled: true });
    const c2 = manager.addCriterion(id, { path: status, minSizeBytes: 10, maxAgeMinutes: 4320, enabled: true });
    expect(c1.ok && c2.ok).toBe(true);

    // Ausente: existência não presumida.
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-failed', businessReason: 'missing' });

    // Presente, recente e acima do mínimo: evidência local verificada (não prova sucesso empresarial).
    const fiscalPath = await writeFresh(root, fiscal, 200, now);
    await writeFresh(root, status, 32, now);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ technicalStatus: 'error', businessStatus: 'verified-ok', businessReason: 'ok' });

    // Vencida: arquivo antigo além da validade.
    const old = new Date(now - 5 * 86_400_000);
    await utimes(fiscalPath, old, old);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'evidence-expired', businessReason: 'too-old' });

    // Acesso negado: nunca vira comprovado.
    const denied = new AutomationManager({
      file: join(root, 'automations-denied.json'),
      collectLocal: async () => payload([jobEvidenceTask(root, now)]),
      now: () => now,
      statLocalEvidence: async (requests) => requests.map((request) => ({
        criterionId: request.criterionId, path: request.path, state: 'denied' as const, error: 'EACCES: acesso negado',
      })),
    });
    await denied.refresh('full');
    const deniedId = denied.snapshot().tasks[0].id;
    denied.addCriterion(deniedId, { path: fiscal, enabled: true });
    await denied.verifyTask(deniedId);
    expect(denied.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'access-denied' });
    expect(denied.snapshot().summary.businessVerified).toBe(0);
  });
});
