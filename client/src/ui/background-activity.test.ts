import { describe, expect, it } from 'vitest';
import { answerSuggestsBackgroundWork, hasBackgroundActivity, localAgentBackgroundRunning, workerTaskBackgroundRunning } from './background-activity';

describe('hasBackgroundActivity', () => {
  it('detecta shell em segundo plano ainda rodando mesmo com status idle', () => {
    expect(hasBackgroundActivity({ id: 'a', shells: [{ id: 's1', background: true }] })).toBe(true);
    expect(hasBackgroundActivity({ id: 'a', shells: [] })).toBe(false);
  });

  it('detecta subagente em execução sob o agente principal', () => {
    const child = { id: 'sub', parentId: 'a', kind: 'sub' as const, status: 'working' as const, background: true };
    expect(hasBackgroundActivity({ id: 'a' }, [child])).toBe(true);
    expect(hasBackgroundActivity({ id: 'a' }, [{ ...child, status: 'done' }])).toBe(false);
    expect(hasBackgroundActivity({ id: 'a' }, [{ ...child, parentId: 'outro' }])).toBe(false);
  });

  it('reconhece respostas que avisam continuação em segundo plano', () => {
    expect(answerSuggestsBackgroundWork('O envio ao portal segue em execução e um vigia vai me avisar quando o processo terminar. Aviso o senhor com o resultado assim que ele concluir.')).toBe(true);
    expect(answerSuggestsBackgroundWork('Lote 3 (repetição): as mesmas 5 — rodando agora (PID 19840). Te aviso quando o lote 3 terminar.')).toBe(true);
    expect(answerSuggestsBackgroundWork('Tarefa concluída. Resultado: 5/5 enviados.')).toBe(false);
    expect(answerSuggestsBackgroundWork('Corrigi o estado: o card agora usa Rodando quando há shell em segundo plano ativo.')).toBe(false);
  });

  it('reconhece o formato de tabela do Marcelo (lote em andamento/rodando)', () => {
    const marcelo = 'Rodando **placas diferentes**, em lotes de 5. A única repetição foi o lote 3.\n\n| Lote | Placas | Resultado |\n|---|---|---|\n| 5 (em andamento) | SVC8G00, SVK7C67 | rodando. |\n\nSão 16 placas distintas enviadas até agora.';
    expect(answerSuggestsBackgroundWork(marcelo)).toBe(true);
    expect(answerSuggestsBackgroundWork('Tudo concluído. Sem tarefas em andamento.')).toBe(false);
    expect(answerSuggestsBackgroundWork('Nada rodando agora; nenhum processo ativo.')).toBe(false);
  });

  it('aplica a mesma regra para agente local e tarefa de Worker', () => {
    const localIdle = {
      id: 'a', status: 'idle',
      recent: [{ kind: 'respond', text: 'Processo iniciado. Segue em execução; te aviso quando terminar.' }],
    };
    expect(localAgentBackgroundRunning(localIdle)).toBe(true);
    expect(localAgentBackgroundRunning({ id: 'a', status: 'idle', recent: [{ kind: 'respond', text: 'Concluído.' }] })).toBe(false);
    const encoded = btoa('Te aviso quando o lote terminar.');
    expect(workerTaskBackgroundRunning({ state: 'idle', events: [{ kind: 'answer', text: encoded }] })).toBe(true);
    expect(workerTaskBackgroundRunning({ state: 'idle', events: [{ kind: 'answer', text: btoa('Tudo concluido.') }] })).toBe(false);
    expect(workerTaskBackgroundRunning({ state: 'working', events: [] })).toBe(false);
  });
});
