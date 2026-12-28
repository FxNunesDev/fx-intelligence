import { describe, expect, it } from 'vitest';
import { localAgentTask, pcVisual, resolveProjectLabel, workerAgentName, workerAgentTask } from './agent-identity';
import { folderName, taskAgentName } from './fx-projects';

describe('identidade dos agentes', () => {
  it('ID-01: nome do agente local vem do servidor e a tarefa vem do título/atividade', () => {
    const agent = { title: 'Auditar lote', activity: { text: 'outra coisa' } } as never;
    expect(localAgentTask(agent)).toBe('Auditar lote');
    expect(localAgentTask({ title: '', activity: { text: 'Executando testes' } } as never)).toBe('Executando testes');
    expect(localAgentTask({ title: '', activity: undefined } as never)).toBe('Sem tarefa em execução');
  });

  it('ID-02: tarefa de Worker usa o nome humano canônico do servidor, nunca a pasta', () => {
    const task = { id: 'task-1', project: 'C:\\Projetos\\PROJETOS', title: 'Validar notas', agentName: 'Beatriz' };
    expect(workerAgentName(task, 'worker-1')).toBe('Beatriz');
    expect(workerAgentTask(task)).toBe('Validar notas');
    expect(taskAgentName({ id: 'task-x', project: 'C:\\Projetos\\PROJETOS' })).not.toContain('PYTHON');
  });

  it('ID-03: nome do projeto prioriza a sala do Escritório e trata a raiz do disco', () => {
    const rooms = [{ id: 'C:\\Projetos\\App', path: 'C:\\Projetos\\App', name: 'App Financeiro' }] as never;
    expect(resolveProjectLabel('local', 'C:\\Projetos\\App', { rooms })).toBe('App Financeiro');
    expect(resolveProjectLabel('worker-1', 'C:\\Projetos\\App', {
      openProjects: [{ pc: 'worker-1', path: 'C:\\Projetos\\App', name: 'Projeto Aberto', openedAt: 1 }],
    })).toBe('Projeto Aberto');
    expect(folderName('C:\\')).toBe('Raiz C:\\');
    expect(resolveProjectLabel('worker-1', 'C:\\', {})).toBe('Raiz C:\\');
  });

  it('ID-04: identidade visual curta do PC na Conversas', () => {
    expect(pcVisual('local', 'NOTEBOOK')).toMatchObject({ label: 'NOTEBOOK', tone: 'notebook' });
    expect(pcVisual('w1', 'PC-REMOTO')).toMatchObject({ label: 'PC AUT', tone: 'aut' });
    expect(pcVisual('w2', 'SERVIDOR')).toMatchObject({ label: 'SRV', tone: 'srv' });
    expect(pcVisual('w3', 'PC-ESCRITORIO')).toMatchObject({ label: 'PC ESC', tone: 'fat' });
  });
});
