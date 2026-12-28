import { describe, expect, it } from 'vitest';
import {
  automationTaskId,
  classifyAutomationTask,
  computeAutomationSummary,
  deriveAutomationAttention,
  deriveAutomationProjectName,
  interpretAutomationResult,
  interpretAutomationTechnicalStatus,
  normalizeAutomationPayload,
  normalizeAutomationTask,
  summarizeAutomationTriggers,
} from './automations';
import type { AutomationComputer, AutomationRawTask, AutomationTask } from './automations';

const base = (over: Partial<AutomationRawTask> = {}): AutomationRawTask => ({
  taskName: 'Rotina Python',
  taskPath: '\\FX\\',
  description: 'Executa a rotina',
  author: 'Usuario',
  state: 'Ready',
  enabled: true,
  lastRunAt: Date.UTC(2026, 11, 18, 12, 0, 0),
  nextRunAt: Date.UTC(2026, 11, 19, 12, 0, 0),
  lastResultCode: 0,
  missedRuns: 0,
  actions: [{ execute: 'C:\\Projetos\\App\\.venv\\Scripts\\python.exe', workingDirectory: 'C:\\Projetos\\App', scriptPath: 'C:\\Projetos\\App\\rotina.py' }],
  triggers: [{ kind: 'daily', enabled: true, startBoundary: '2026-12-19T08:30:00', daysInterval: 1 }],
  ...over,
});
const opts = { computerId: 'w1', computerName: 'SRV', collectedAt: 1_700_000_000_000 };

describe('interpretação do Agendador de Tarefas', () => {
  it('AUT-01: identifica Python, BAT e PowerShell como tarefas relevantes', () => {
    const py = normalizeAutomationTask(base(), opts)!;
    expect(py.relevance).toBe('relevant');
    expect(py.scriptPath).toBe('C:\\Projetos\\App\\rotina.py');
    expect(py.projectName).toBe('App');
    expect(py.executable).toContain('python.exe');
    expect(py.technicalStatus).toBe('ok');
    expect(py.businessStatus).toBe('unknown');

    const bat = normalizeAutomationTask(base({ taskName: 'Baixa BAT', actions: [{ execute: 'cmd.exe', workingDirectory: 'C:\\Projetos\\Baixa', scriptPath: 'C:\\Projetos\\Baixa\\baixa.bat' }] }), opts)!;
    expect(bat.relevance).toBe('relevant');
    expect(bat.projectName).toBe('Baixa');

    const ps = normalizeAutomationTask(base({ taskName: 'PowerShell', actions: [{ execute: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', workingDirectory: 'C:\\Projetos\\Sync', scriptPath: 'C:\\Projetos\\Sync\\sync.ps1' }] }), opts)!;
    expect(ps.relevance).toBe('relevant');
    expect(ps.projectName).toBe('Sync');

    expect(classifyAutomationTask({ taskPath: '\\Microsoft\\Windows\\Update\\', author: 'Microsoft Corporation' })).toBe('native');
  });

  it('AUT-02: tarefa nunca executada, desabilitada, executando e com erro', () => {
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Ready', lastResultCode: 0x41303 })).toBe('never-run');
    expect(interpretAutomationTechnicalStatus({ enabled: false, state: 'Disabled', lastResultCode: 0 })).toBe('disabled');
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Running', lastResultCode: 0x41301 })).toBe('running');
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Ready', lastRunAt: Date.UTC(2026, 0, 1), lastResultCode: 1 })).toBe('error');
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Ready', lastRunAt: Date.UTC(2026, 0, 1), lastResultCode: 0 })).toBe('ok');
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Ready', lastResultCode: 0x41300 })).toBe('scheduled');
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Unknown' })).toBe('unknown');
  });

  it('AUT-03: códigos especiais do Agendador são interpretados sem virar sucesso de negócio', () => {
    expect(interpretAutomationResult(0x41300)).toMatchObject({ code: 0x41300, name: 'SCHED_S_TASK_READY', kind: 'ready', hex: '0x00041300' });
    expect(interpretAutomationResult(0x41303)).toMatchObject({ name: 'SCHED_S_TASK_HAS_NOT_RUN', kind: 'not-run' });
    expect(interpretAutomationResult(0x41306)).toMatchObject({ name: 'SCHED_S_TASK_TERMINATED', kind: 'error' });
    expect(interpretAutomationResult(0x8004131f)).toMatchObject({ name: 'SCHED_E_ALREADY_RUNNING', kind: 'error' });
    expect(interpretAutomationResult(-2147024894)).toMatchObject({ code: 0x80070002, kind: 'error' });
    expect(interpretAutomationTechnicalStatus({ enabled: true, state: 'Ready', lastResultCode: 0x41304 })).toBe('unknown');
    const ok = normalizeAutomationTask(base({ lastResultCode: 0, lastRunAt: Date.UTC(2026, 0, 1) }), opts)!;
    expect(ok.technicalStatus).toBe('ok');
    expect(ok.businessStatus).toBe('unknown');
    expect(ok.resultCodeName).toBe('SCHED_S_TASK_SUCCESS');
  });

  it('AUT-04: datas ausentes/inválidas ficam ausentes, sem inventar horários nem duração', () => {
    const task = normalizeAutomationTask(base({
      lastRunAt: 0, nextRunAt: 99999999999999, lastResultCode: 0x41303, missedRuns: undefined,
    }), opts)!;
    expect(task.lastRunAt).toBeUndefined();
    expect(task.nextRunAt).toBeUndefined();
    expect(task.missedRuns).toBeUndefined();
    expect(task.durationMs).toBeUndefined();
    expect(task.technicalStatus).toBe('never-run');
  });

  it('AUT-05: mesmo nome em PCs diferentes gera ids diferentes e estáveis entre coletas', () => {
    const a = normalizeAutomationTask(base({ taskName: 'Igual' }), { ...opts, computerId: 'pc-a', computerName: 'PC A' })!;
    const b = normalizeAutomationTask(base({ taskName: 'Igual' }), { ...opts, computerId: 'pc-b', computerName: 'PC B', collectedAt: 1_700_000_100_000 })!;
    const a2 = normalizeAutomationTask(base({ taskName: 'Igual' }), { ...opts, computerId: 'pc-a', computerName: 'PC A', collectedAt: 1_700_000_200_000 })!;
    expect(a.id).not.toBe(b.id);
    expect(a.id).toBe(a2.id);
    expect(a.id).toBe(automationTaskId('pc-a', '\\FX\\', 'Igual'));
  });

  it('AUT-06: argumentos e campos desconhecidos (segredos) nunca saem da normalização', () => {
    const raw = {
      ...base({
        actions: [{ execute: 'C:\\Python\\python.exe', workingDirectory: 'C:\\Projetos\\App', scriptPath: 'C:\\Projetos\\App\\rotina.py', arguments: '--token SEGREDO123 --password=minhasenha', password: 'SEGREDO123' }],
      }),
      token: 'TOKEN_SECRETO',
      cookie: 'SESSION=abc',
    } as AutomationRawTask & Record<string, unknown>;
    const task = normalizeAutomationTask(raw, opts)!;
    const json = JSON.stringify(task);
    expect(json).not.toContain('SEGREDO123');
    expect(json).not.toContain('minhasenha');
    expect(json).not.toContain('TOKEN_SECRETO');
    expect(json).not.toContain('SESSION');
    expect('arguments' in task).toBe(false);
    expect(task.scriptPath).toBe('C:\\Projetos\\App\\rotina.py');
    expect(task.description).not.toMatch(/[\u0000-\u001f]/);
  });

  it('AUT-07: tarefas nativas da Microsoft ficam fora do payload padrão', () => {
    const native = base({ taskName: 'Windows Update', taskPath: '\\Microsoft\\Windows\\UpdateOrchestrator\\', author: 'Microsoft Corporation' });
    const business = base({ taskName: 'Rotina' });
    const tasks = normalizeAutomationPayload({ ok: true, tasks: [native, business] }, { ...opts, computerId: 'local', computerName: 'NOTEBOOK' });
    expect(tasks.map((t) => t.taskName)).toEqual(['Rotina']);
    expect(normalizeAutomationTask(native, opts)!.relevance).toBe('native');
  });

  it('AUT-08: gatilhos, projeto e classificação de candidatas', () => {
    const summary = summarizeAutomationTriggers([
      { kind: 'daily', enabled: true, startBoundary: '2026-12-19T08:30:00', daysInterval: 1, interval: 'PT2H' },
      { kind: 'logon', enabled: true },
    ]);
    expect(summary.scheduleType).toBe('daily');
    expect(summary.summary).toContain('Diária');
    expect(summary.frequency).toBe('2 hora(s)');
    expect(deriveAutomationProjectName({ scriptPath: 'C:\\Projetos\\MeuApp\\run.py' }, ['C:\\Projetos'])).toBe('MeuApp');
    expect(classifyAutomationTask({ executable: 'C:\\Program Files\\Algum\\app.exe' })).toBe('candidate');
    expect(classifyAutomationTask({ executable: 'C:\\Users\\usuario\\Desktop\\MeuApp\\app.exe' })).toBe('relevant');
  });

  it('AUT-09: resumo, atenção e estados offline/desatualizado são distintos', () => {
    const make = (over: Partial<AutomationTask>): AutomationTask => ({ ...normalizeAutomationTask(base(), opts)!, ...over });
    const tasks = [
      make({ id: 't1', technicalStatus: 'error', lastResultCode: 1 }),
      make({ id: 't2', technicalStatus: 'running', missedRuns: 2 }),
      make({ id: 't3', technicalStatus: 'unknown', online: false, stale: true }),
      make({ id: 't4', technicalStatus: 'ok', stale: true, online: true }),
    ];
    const computers: AutomationComputer[] = [
      { id: 'w1', name: 'SRV', kind: 'worker', online: false, stale: true, collectorAvailable: true, taskCount: 4, candidateCount: 0 },
      { id: 'w2', name: 'PC2', kind: 'worker', online: true, stale: false, collectorAvailable: true, taskCount: 0, candidateCount: 0, lastError: 'timeout' },
    ];
    expect(computeAutomationSummary(tasks, computers)).toMatchObject({ total: 4, running: 1, error: 1, computersOnline: 1, stale: 2 });
    const kinds = deriveAutomationAttention(tasks, computers).map((item) => item.kind);
    expect(kinds).toContain('task-error');
    expect(kinds).toContain('missed-runs');
    expect(kinds).toContain('needs-verification');
    expect(kinds).toContain('computer-offline');
    expect(kinds).toContain('collection-failed');
    expect(kinds).toContain('stale-data');
  });
});
