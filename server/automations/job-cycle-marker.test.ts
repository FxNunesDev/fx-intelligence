// Verificação segura do marcador operacional ULTIMO_CICLO.json.
// Todos os arquivos ficam em diretório temporário; nenhum dado de produção é tocado.
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationCriterion, AutomationEvidenceStat } from '../../shared/business-evidence';
import { evaluateBusinessEvidence } from '../../shared/business-evidence';
import type { AutomationCollectorPayload, AutomationRawTask } from '../../shared/automations';
import { parseJobCycleMarkerText, JOB_CYCLE_MARKER_MAX_BYTES } from '../../shared/job-cycle-marker';
import { AutomationManager } from './manager';
import { statLocalEvidence } from './evidence';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const REL = 'rotina\\controle\\operacao_real\\ULTIMO_CICLO.json';
const NOW = Date.parse('2026-12-20T12:00:00.000Z');

async function workspace(): Promise<{ root: string; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'fx-job-marker-'));
  roots.push(root);
  return { root, file: join(root, 'automations.json') };
}

function payload(tasks: AutomationRawTask[]): AutomationCollectorPayload {
  return { ok: true, mode: 'full', complete: true, tasks };
}

function task(root: string): AutomationRawTask {
  return {
    taskName: 'FXROTINA_HOST_ROTINA_30MIN',
    taskPath: '\\',
    description: 'FXROTINA:HOST - coleta ROTINA',
    author: 'Usuario',
    state: 'Ready',
    enabled: true,
    lastRunAt: NOW - 60_000,
    lastResultCode: 0,
    missedRuns: 0,
    actions: [{ execute: join(root, '.venv', 'Scripts', 'pythonw.exe'), workingDirectory: root }],
    triggers: [{ kind: 'weekly', enabled: true, startBoundary: '2026-10-08T07:30:00-03:00', interval: 'PT1H', duration: 'PT11H', daysOfWeek: 62 }],
  };
}

function marker(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    timestamp: new Date(NOW - 60_000).toISOString(),
    execucao: 'abc123def456',
    data_inicial: '2026-12-20',
    data_final: '2026-12-20',
    status: 'SUCESSO',
    sucesso: true,
    codigo: 0,
    etapa: '',
    mensagem: '',
    checkpoint: '2026-12-19',
    falhas_consecutivas: 0,
    duracao_segundos: 52.1,
    dry_run: false,
    ...over,
  };
}

async function writeMarker(root: string, content: unknown, mtimeAgeMs = 60_000): Promise<string> {
  const path = join(root, REL);
  await mkdir(dirname(path), { recursive: true });
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  await writeFile(path, text, 'utf8');
  const at = new Date(NOW - mtimeAgeMs);
  await utimes(path, at, at);
  return path;
}

async function managerFor(root: string, file: string, overrides: Partial<ConstructorParameters<typeof AutomationManager>[0]> = {}): Promise<{ manager: AutomationManager; id: string }> {
  const manager = new AutomationManager({
    file,
    collectLocal: async () => payload([task(root)]),
    now: () => NOW,
    ...overrides,
  });
  await manager.refresh('full');
  const id = manager.snapshot().tasks[0].id;
  return { manager, id };
}

async function addMarkerCriterion(manager: AutomationManager, id: string, over: Record<string, unknown> = {}): Promise<void> {
  const added = manager.addCriterion(id, { label: 'Resultado do ciclo da rotina', path: REL, maxAgeMinutes: 60, enabled: true, ...over });
  expect(added.ok).toBe(true);
}

describe('ULTIMO_CICLO.json: verificação segura do resultado ROTINA', () => {
  it('rejeita sucesso contraditório e datas de calendário inválidas', () => {
    for (const invalid of [
      { codigo: 20, sucesso: false },
      { data_inicial: '2026-02-30' },
      { data_final: '2026-13-01' },
      { checkpoint: '2025-02-29' },
    ]) {
      expect(parseJobCycleMarkerText(JSON.stringify(marker(invalid)))).toEqual({ ok: false, reason: 'job-invalid-schema' });
    }
    expect(parseJobCycleMarkerText(JSON.stringify(marker({ checkpoint: '2024-02-29' })))).toMatchObject({ ok: true, outcome: 'success' });
  });

  it.runIf(process.platform === 'win32')('ROTINA-01: sucesso legítimo confirma conclusão e preserva o resumo validado', async () => {
    const { root, file } = await workspace();
    await writeMarker(root, marker());
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id);
    await manager.verifyTask(id);

    const snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({
      businessStatus: 'verified-ok',
      businessReason: 'ok',
      evidence: {
        businessStatus: 'verified-ok',
        reason: 'ok',
        checks: [{
          state: 'ok',
          reason: 'ok',
          jobCycle: {
            schema: 1,
            execucao: 'abc123def456',
            status: 'SUCESSO',
            sucesso: true,
            codigo: 0,
            dry_run: false,
          },
        }],
      },
    });
    expect(snap.summary.businessVerified).toBe(1);
    expect(snap.summary.businessFailed).toBe(0);

    const reloaded = new AutomationManager({ file, collectLocal: async () => payload([]), now: () => NOW });
    expect(reloaded.taskDetail(id)?.evidence?.checks[0]?.jobCycle).toMatchObject({
      status: 'SUCESSO', codigo: 0, execucao: 'abc123def456', dry_run: false,
    });
  });

  it.runIf(process.platform === 'win32')('ROTINA-02: erro posterior ao sucesso sobrescreve o resultado sem falso sucesso', async () => {
    const { root, file } = await workspace();
    await writeMarker(root, marker());
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-ok', businessReason: 'ok' });

    await writeMarker(root, marker({
      status: 'ERRO', sucesso: false, codigo: 20, etapa: 'ORQUESTRADOR', mensagem: 'returncode=1', falhas_consecutivas: 4,
    }));
    await manager.verifyTask(id);
    const snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({
      businessStatus: 'verified-failed',
      businessReason: 'job-failed',
      evidence: {
        checks: [{
          state: 'failed',
          reason: 'job-failed',
          jobCycle: { status: 'ERRO', sucesso: false, codigo: 20, etapa: 'ORQUESTRADOR' },
        }],
      },
    });
    expect(snap.summary.businessVerified).toBe(0);
    expect(snap.summary.businessFailed).toBe(1);
    expect(snap.attention.some((item) => item.kind === 'business-failed' && item.evidenceReason === 'job-failed')).toBe(true);
    expect(manager.history(id).some((event) => event.kind === 'business-failed')).toBe(true);
  });

  it.runIf(process.platform === 'win32')('ROTINA-03: JSON inválido, esquema adulterado e tamanho máximo nunca confirmam', async () => {
    const { root, file } = await workspace();
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id);

    await writeMarker(root, '{json invalido');
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'job-invalid-json' });
    expect(manager.snapshot().attention.some((item) => item.kind === 'business-unverified' && item.evidenceReason === 'job-invalid-json')).toBe(true);

    await writeMarker(root, marker({ status: 'ERRO', sucesso: true, codigo: 20 }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'job-invalid-schema' });

    await writeMarker(root, marker({ campo_extra: 'adulterado' }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'job-invalid-schema' });

    const oversized = `${JSON.stringify(marker())}${' '.repeat(JOB_CYCLE_MARKER_MAX_BYTES)}`;
    expect(Buffer.byteLength(oversized, 'utf8')).toBeGreaterThan(JOB_CYCLE_MARKER_MAX_BYTES);
    await writeMarker(root, oversized);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-failed', businessReason: 'too-large' });
    expect(manager.snapshot().summary.businessVerified).toBe(0);
  });

  it.runIf(process.platform === 'win32')('ROTINA-04: execução dry-run/homologação não comprova conclusão', async () => {
    const { root, file } = await workspace();
    await writeMarker(root, marker({ dry_run: true }));
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({
      businessStatus: 'verified-failed',
      businessReason: 'job-dry-run',
      evidence: { checks: [{ state: 'failed', reason: 'job-dry-run', jobCycle: { dry_run: true, sucesso: true, codigo: 0 } }] },
    });
    expect(manager.snapshot().summary.businessVerified).toBe(0);
  });

  it.runIf(process.platform === 'win32')('ROTINA-05: timestamp inválido ou futuro é rejeitado; marcador antigo vence', async () => {
    const { root, file } = await workspace();
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id, { maxAgeMinutes: 60 });

    await writeMarker(root, marker({ timestamp: '20-12-2026 00:00:00' }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'job-timestamp-invalid' });

    await writeMarker(root, marker({ timestamp: new Date(NOW + 3_600_000).toISOString() }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'job-timestamp-future' });

    await writeMarker(root, marker({ timestamp: new Date(NOW - 2 * 3_600_000).toISOString() }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'evidence-expired', businessReason: 'too-old' });

    // Arquivo com mtime recente não revigora um ciclo antigo do próprio marcador.
    await writeMarker(root, marker({ timestamp: new Date(NOW - 2 * 3_600_000).toISOString() }), 0);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'evidence-expired', businessReason: 'too-old' });
  });

  it.runIf(process.platform === 'win32')('ROTINA-06: adiamento e bloqueio são reconhecidos sem confirmar conclusão', async () => {
    const { root, file } = await workspace();
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id);

    await writeMarker(root, marker({ status: 'SUCESSO_COM_ADIAMENTO', sucesso: true, codigo: 0 }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({
      businessStatus: 'verified-failed',
      businessReason: 'job-postponed',
      evidence: { checks: [{ state: 'failed', reason: 'job-postponed', jobCycle: { status: 'SUCESSO_COM_ADIAMENTO' } }] },
    });

    await writeMarker(root, marker({ status: 'ADIADO_CONCORRENCIA', sucesso: false, codigo: 75, etapa: 'LOCK', mensagem: 'pid_anterior=123' }));
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({
      businessStatus: 'verified-failed',
      businessReason: 'job-blocked',
      evidence: { checks: [{ state: 'failed', reason: 'job-blocked', jobCycle: { status: 'ADIADO_CONCORRENCIA', codigo: 75, etapa: 'LOCK' } }] },
    });
    expect(manager.snapshot().summary.businessVerified).toBe(0);
  });

  it('ROTINA-07: ausente, acesso negado e junction preservam as proteções de caminho', async () => {
    const { root, file } = await workspace();
    const { manager, id } = await managerFor(root, file, {
      statLocalEvidence: async (requests) => requests.map((request) => ({
        criterionId: request.criterionId, path: request.path, state: 'denied' as const, reason: 'access-denied' as const, error: 'EACCES',
      })),
    });
    await addMarkerCriterion(manager, id);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'access-denied' });
    expect(manager.snapshot().summary.businessVerified).toBe(0);

    // Ausente em manager real.
    const real = await managerFor(root, join(root, 'outro.json'));
    await addMarkerCriterion(real.manager, real.id);
    await real.manager.verifyTask(real.id);
    expect(real.manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-failed', businessReason: 'missing' });

    // Junction interna apontando para marcador fora da raiz: continua negada sem ler conteúdo.
    // Em ambientes que bloqueiam criação de junction (EPERM), valida a contenção lexical equivalente.
    const outside = await mkdtemp(join(tmpdir(), 'fx-job-marker-outside-'));
    roots.push(outside);
    await writeMarker(outside, marker());
    const junctionPath = join(root, 'atalho', 'rotina', 'controle', 'operacao_real', 'ULTIMO_CICLO.json');
    try {
      await symlink(outside, join(root, 'atalho'), 'junction');
      const stat = await statLocalEvidence([{ criterionId: 'c1', path: junctionPath, root }]);
      expect(stat[0]).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'EPERM' && code !== 'EACCES') throw error;
      const stat = await statLocalEvidence([{ criterionId: 'c1', path: join(outside, REL), root }]);
      expect(stat[0]).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    }
  });

  it('ROTINA-08: critério do marcador em Worker sem leitura de conteúdo fica não verificado', () => {
    const criterion: AutomationCriterion = {
      id: 'c1', taskId: 't1', computerId: 'worker', path: 'C:\\Projetos\\rotina\\controle\\operacao_real\\ULTIMO_CICLO.json',
      enabled: true, createdAt: 1, updatedAt: 1, maxAgeMinutes: 4320,
    };
    const stat: AutomationEvidenceStat = {
      criterionId: 'c1', path: criterion.path, state: 'ok', exists: true, sizeBytes: 600, modifiedAt: NOW - 60_000,
    };
    const evaluation = evaluateBusinessEvidence([criterion], [stat], NOW, 'worker', 't1');
    expect(evaluation).toMatchObject({
      businessStatus: 'unknown',
      reason: 'job-validation-unavailable',
      checks: [{ state: 'error', reason: 'job-validation-unavailable' }],
    });
  });

  it.runIf(process.platform === 'win32')('ROTINA-09: leitura local não abre arquivo acima do limite máximo', async () => {
    const { root } = await workspace();
    const path = await writeMarker(root, `${JSON.stringify(marker())}${' '.repeat(JOB_CYCLE_MARKER_MAX_BYTES)}`);
    const stat = await statLocalEvidence([{ criterionId: 'c1', path, root }]);
    expect(stat[0]).toMatchObject({
      state: 'ok',
      jobCycle: { outcome: 'invalid', reason: 'too-large' },
    });
    expect(stat[0].sizeBytes).toBeGreaterThan(JOB_CYCLE_MARKER_MAX_BYTES);
  });

  it.runIf(process.platform === 'win32')('ROTINA-10: exemplo de SUCESSO do agendador ROTINA', async () => {
    const { root, file } = await workspace();
    const success = {
      schema: 1,
      timestamp: '2026-12-18T15:03:51-03:00',
      execucao: '516277e057fc',
      data_inicial: '2026-12-18',
      data_final: '2026-12-18',
      status: 'SUCESSO',
      sucesso: true,
      codigo: 0,
      etapa: '',
      mensagem: '',
      checkpoint: '2026-12-18',
      falhas_consecutivas: 0,
      duracao_segundos: 52.251,
      dry_run: false,
    };
    await writeMarker(root, success);
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id, { maxAgeMinutes: 4320 });
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({
      businessStatus: 'verified-ok',
      businessReason: 'ok',
      evidence: { checks: [{ jobCycle: { status: 'SUCESSO', execucao: '516277e057fc', codigo: 0, dry_run: false } }] },
    });
  });

  it.runIf(process.platform === 'win32')('ROTINA-11: exemplo de ERRO com campos opcionais vazios do produtor ROTINA', async () => {
    const { root, file } = await workspace();
    const error = {
      schema: 1,
      timestamp: '2026-12-18T19:03:08-03:00',
      execucao: '6568aaeb8993',
      data_inicial: '',
      data_final: '',
      status: 'ERRO',
      sucesso: false,
      codigo: 20,
      etapa: 'ORQUESTRADOR',
      mensagem: 'returncode=1',
      checkpoint: '',
      falhas_consecutivas: 4,
      duracao_segundos: 9.703,
      dry_run: false,
    };
    await writeMarker(root, error);
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id, { maxAgeMinutes: 4320 });
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({
      businessStatus: 'verified-failed',
      businessReason: 'job-failed',
      evidence: { checks: [{ state: 'failed', reason: 'job-failed', jobCycle: { status: 'ERRO', codigo: 20, etapa: 'ORQUESTRADOR' } }] },
    });
  });

  it.runIf(process.platform === 'win32')('ROTINA-12: exemplo de BLOQUEIO/LOCK do agendador ROTINA com campos opcionais vazios', async () => {
    const { root, file } = await workspace();
    const blocked = {
      schema: 1,
      timestamp: '2026-12-20T08:59:00-03:00',
      execucao: 'lock123abc45',
      data_inicial: '',
      data_final: '',
      status: 'ADIADO_CONCORRENCIA',
      sucesso: false,
      codigo: 75,
      etapa: 'LOCK',
      mensagem: 'pid_anterior=12345',
      checkpoint: '',
      falhas_consecutivas: 1,
      duracao_segundos: 0.001,
      dry_run: false,
    };
    await writeMarker(root, blocked);
    const { manager, id } = await managerFor(root, file);
    await addMarkerCriterion(manager, id, { maxAgeMinutes: 4320 });
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({
      businessStatus: 'verified-failed',
      businessReason: 'job-blocked',
      evidence: { checks: [{ state: 'failed', reason: 'job-blocked', jobCycle: { status: 'ADIADO_CONCORRENCIA', codigo: 75, etapa: 'LOCK' } }] },
    });
  });

  it.runIf(process.platform === 'win32')('ROTINA-13: troca por junction/arquivo entre validação, abertura e leitura é bloqueada pela identidade', async () => {
    for (const fase of ['beforeMarkerOpen', 'afterMarkerOpen'] as const) {
      const { root } = await workspace();
      const outside = await mkdtemp(join(tmpdir(), 'fx-job-swap-'));
      roots.push(outside);
      // O caminho validado começa com um ERRO; o destino externo tem um SUCESSO.
      await writeMarker(root, marker({
        status: 'ERRO', sucesso: false, codigo: 20, etapa: 'ORQUESTRADOR', mensagem: 'returncode=1', checkpoint: '',
      }));
      const outsideSuccess = marker({ status: 'SUCESSO', sucesso: true, codigo: 0 });
      await writeFile(join(outside, 'ULTIMO_CICLO.json'), JSON.stringify(outsideSuccess), 'utf8');
      const path = join(root, REL);
      const targetDir = dirname(path);
      const swap = async () => {
        await rm(targetDir, { recursive: true, force: true });
        try {
          await symlink(outside, targetDir, 'junction');
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code;
          if (code !== 'EPERM' && code !== 'EACCES') throw error;
          // Fallback sem privilégio de junction: troca o arquivo por outro com identidade diferente.
          await mkdir(targetDir, { recursive: true });
          await writeFile(path, JSON.stringify(outsideSuccess), 'utf8');
          const at = new Date(NOW - 60_000);
          await utimes(path, at, at);
        }
      };
      const stat = await statLocalEvidence([{ criterionId: 'c1', path, root }], { [fase]: swap });
      expect(stat[0]).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
      expect(stat[0].jobCycle).toBeUndefined();
      expect(stat[0]).not.toMatchObject({ state: 'ok' });
    }
  });
});
