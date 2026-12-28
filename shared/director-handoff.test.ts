import { describe, expect, it } from 'vitest';
import {
  answersSince, asksAboutProgress, buildHandoffPrompt, findDirectorHandoff, handoffIntent, interpretDelegationResult,
  parseDelegationProposal, planModeRefusal, resolveHandoffTarget, scopeHandoffAgents, scopeHandoffProjects, subagentPolicy, withoutNegatedCommands,
} from './director-handoff';

const directors = [
  { id: 'local', name: 'ATLAS', pcName: 'NOTEBOOK' },
  { id: 'srv', name: 'ORION', pcName: 'SRV' },
  { id: 'win', name: 'VEGA', pcName: 'PC-REMOTO' },
];

it('preserva encaminhamento explícito com limites e pedido de retorno', () => {
  expect(handoffIntent('[TESTE FX DIRETORIA] Encaminhe ao agente Fábio. Não use ferramentas. Mostre a resposta recebida.')).toBe('correcao');
  expect(handoffIntent('Qual o status do encaminhamento? Não execute nada.')).toBe('consulta');
  expect(handoffIntent('Não encaminhe nada. Mostre o status.')).toBe('consulta');
});

it('reconhece cobrança de andamento sem confundir pedido novo', () => {
  expect(asksAboutProgress('CADE AS RESPOSTAS? DEMORANDO')).toBe(true);
  expect(asksAboutProgress('Qual o status do relatório?')).toBe(true);
  expect(asksAboutProgress('PRECISAMOS PEGAR O PROJETO DA LOJAAPP E REESTRUTURAR AGORA')).toBe(false);
  expect(asksAboutProgress('Envie as respostas do relatório para o cliente')).toBe(false);
  expect(asksAboutProgress('Explique como funciona o fechamento')).toBe(false);
});

it('não transforma proibições em encaminhamento ou execução', () => {
  const request = 'Responda somente VINCULO_OK. Não use ferramentas, não altere arquivos e não delegue.';
  expect(handoffIntent(request)).toBe('consulta');
  expect(withoutNegatedCommands(request)).not.toMatch(/\b(?:delegue|altere)\b/);
  expect(findDirectorHandoff('Não encaminhe ao Orion. Responda aqui.', 'local', directors)).toBeUndefined();
  expect(handoffIntent('Encaminhe ao agente. Não altere arquivos.')).toBe('correcao');
});

it('não delega quando o CEO pede para primeiro desenvolver o processo com ele e só depois delegar', () => {
  const request = 'ORION O JOAO JA ESTA RODANDO UMA ALTERACAO NO BANCO, AGORA PRECISO DE OUTRO AGENTE PRA TRATAR A TELA DE PRODUCAO.\nAQUI TEMOS PRIMEIRO EU E VOCE DESENVOLVER O PROCESSO E DEPOIS DELEGAR A ALGUM AGENTE OK?';
  expect(handoffIntent(request)).toBe('consulta');
  expect(handoffIntent('Vamos primeiro desenvolver o processo e depois delegar ao agente')).toBe('consulta');
  expect(handoffIntent('Pode esperar para delegar; vamos conversar antes')).toBe('consulta');
  expect(handoffIntent('Antes de delegar, me explique o plano')).toBe('consulta');
  expect(handoffIntent('Corrija o bug do relatório mensal agora')).toBe('correcao');
});

it('reconhece pedidos de implementação/estruturação como correção (modo Executar)', () => {
  expect(handoffIntent('VAMOS ESTRUTURAR AGORA NO PROGRAMA O FLUXO DE PRODUCAO. EU SOU O CRIADOR E NAO O CLIENTE, ENTAO EU CRIO A FERRAMENTA E A TORNO USUAL')).toBe('correcao');
  expect(handoffIntent('Vamos configurar e implementar o fluxo de produção por empresa')).toBe('correcao');
  expect(handoffIntent('Desenvolva o painel genérico com telas configuráveis')).toBe('correcao');
  expect(handoffIntent('É pra fazer o desenho e implementar conforme eu passei')).toBe('correcao');
  expect(handoffIntent('Qual o status do relatório?')).toBe('consulta');
});

it('restringe o encaminhamento ao projeto pedido e rejeita outro projeto', () => {
  const targets = [
    { project: 'C:\\Rede\\sigma_reverse', projectName: 'sigma_reverse' },
    { project: 'C:\\Rede\\SIGMA_BAIXA\\MIGRACAO_SIGMA_BAIXA_SERVIDOR', projectName: 'MIGRACAO_SIGMA_BAIXA_SERVIDOR' },
  ];
  expect(scopeHandoffProjects(targets, 'Baixe no sigma_reverse').targets).toEqual([targets[0]]);
  expect(scopeHandoffProjects(targets, 'Falei SIGMA_REVERSE, ele foi pra SIGMA_BAIXA_SERVIDOR').targets).toEqual([targets[0]]);
  expect(scopeHandoffProjects(targets.slice(1), 'Baixe no sigma_reverse').targets).toEqual([]);
  expect(scopeHandoffProjects(targets, 'Analise o status').targets).toEqual(targets);
});

it('restringe o encaminhamento ao agente nomeado e preserva o agente fixo na correção', () => {
  const targets = [
    { key: 'fx:srv:joao', targetName: 'João', project: 'C:\\LojaApp', projectName: 'LojaApp', fixed: true },
    { key: 'fx:srv:fernanda', targetName: 'Fernanda', project: 'C:\\Rede\\sigma_reverse', projectName: 'sigma_reverse', fixed: true },
    { key: 'fx:srv:outro', targetName: 'Outro agente', project: 'C:\\Rede\\outro', projectName: 'outro' },
  ];
  expect(scopeHandoffAgents(targets, 'MANDAR PRA FERNANDA').targets).toEqual([targets[1]]);
  expect(scopeHandoffAgents(targets, 'envia pro João').targets).toEqual([targets[0]]);
  expect(scopeHandoffAgents(targets, 'NAO SEU BURRO É O QUE TRATEI COM ELA AGORINHA', { recentAgent: 'Fernanda' }).targets).toEqual([targets[1]]);
  expect(scopeHandoffAgents(targets, 'ELA QUEM EXTRAIU OS DADOS QUE EU PEDI', { recentAgent: 'Fernanda' }).targets).toEqual([targets[1]]);
  expect(scopeHandoffAgents(targets, 'Analise o status').targets).toEqual(targets);
});
describe('encaminhamento entre diretores', () => {
  it('reconhece o diretor de outro computador', () => {
    expect(findDirectorHandoff('Atlas, passa a demanda pro Orion', 'local', directors))
      .toEqual({ targetId: 'srv', instruction: 'Atlas, passa a demanda pro Orion' });
  });
  it('recupera a demanda anterior quando o CEO esclarece o papel', () => {
    expect(findDirectorHandoff('Ele não é agente, é o diretor do SRV', 'local', directors, 'Passe a demanda ao Orion'))
      .toEqual({ targetId: 'srv', instruction: 'Passe a demanda ao Orion' });
  });
  it('não confunde menção ou destino ambíguo com encaminhamento', () => {
    expect(findDirectorHandoff('Qual o status do Orion?', 'local', directors)).toBeUndefined();
    expect(findDirectorHandoff('Envie para Orion e Vega', 'local', directors)).toBeUndefined();
  });
});

describe('contrato de handoff consulta x correção', () => {
  it('recupera a resposta nova mesmo quando o histórico circular perdeu eventos', () => {
    expect(answersSince([{ at: 10 }, { at: 30 }], 20)).toEqual([{ at: 30 }]);
  });
  it('resolve nomes de projeto equivalentes sem confundir caminhos ou versões', () => {
    const targets = [
      { key: 'fx:win:1', targetName: 'Agente', project: 'R:\\Projetos\\APP_MONITOR_1.0.0', projectName: 'APP_MONITOR_1.0.0' },
    ];
    expect(resolveHandoffTarget(targets, 'fx:win:1', 'APP Monitor 1.0.0')?.key).toBe('fx:win:1');
    expect(resolveHandoffTarget(targets, 'fx:win:1', 'APP_MONITOR_1.0.0 (R:\\Projetos\\APP_MONITOR_1.0.0)')?.key).toBe('fx:win:1');
    expect(resolveHandoffTarget(targets, 'fx:win:antigo', 'APP Monitor 1.0.0')?.key).toBe('fx:win:1');
    expect(resolveHandoffTarget(targets, 'fx:win:1', 'APP Monitor')).toBeUndefined();
    expect(resolveHandoffTarget(targets, 'fx:win:1', 'C:\\Outro\\APP_MONITOR_1.0.0')).toBeUndefined();
  });
  it('não executa na pasta geral e resolve o projeto específico confirmado', () => {
    const targets = [
      { key: 'douglas', targetName: 'DOUGLAS', project: 'C:\\Rede', projectName: 'Rede', container: true },
      { key: 'sigma', targetName: 'Sigma novo agente', project: 'C:\\Rede\\sigma_reverse', projectName: 'sigma_reverse' },
      { key: 'baixa', targetName: 'Baixa novo agente', project: 'C:\\Rede\\SIGMA_BAIXA', projectName: 'SIGMA_BAIXA' },
    ];
    expect(resolveHandoffTarget(targets, 'douglas')).toBeUndefined();
    expect(resolveHandoffTarget(targets, 'douglas', 'sigma_reverse')?.key).toBe('sigma');
    expect(resolveHandoffTarget(targets, 'douglas', 'Rede')).toBeUndefined();
    expect(resolveHandoffTarget(targets, 'sigma', 'SIGMA_BAIXA')).toBeUndefined();
  });
  it('separa consulta/status de correção/execução', () => {
    expect(handoffIntent('Qual o status do relatório?')).toBe('consulta');
    expect(handoffIntent('Explique como funciona o fechamento')).toBe('consulta');
    expect(handoffIntent('Corrija o bug do relatório mensal')).toBe('correcao');
    expect(handoffIntent('Implemente a validação e rode os testes')).toBe('correcao');
  });

  it('monta prompt somente leitura para consulta e permite bloco delegacao na correção', () => {
    const consulta = buildHandoffPrompt({
      directorName: 'ORION', pcName: 'SRV', text: 'Qual o status?', intent: 'consulta', rosterText: '- alvo: a',
    });
    expect(consulta).toContain('SOMENTE LEITURA');
    expect(consulta).toContain('NÃO inclua bloco');
    const correcao = buildHandoffPrompt({
      directorName: 'ORION', pcName: 'SRV', text: 'Corrija o bug', intent: 'correcao', rosterText: '- alvo: a',
    });
    expect(correcao).toContain('```delegacao');
    expect(correcao).toContain('Critérios de entrega');
  });

  it('extrai bloco delegacao válido e sinaliza bloco inválido', () => {
    const valid = parseDelegationProposal('Vou delegar.\n```delegacao\n{"alvo":"Agente A","instrucao":"Corrigir"}\n```');
    expect(valid.rest).toBe('Vou delegar.');
    expect(valid.proposal).toEqual({ alvo: 'Agente A', instrucao: 'Corrigir' });
    const invalid = parseDelegationProposal('```delegacao\n{quebrado}\n```');
    expect(invalid.invalid).toBe(true);
    expect(parseDelegationProposal('Só texto, sem bloco').proposal).toBeUndefined();
  });

  it('resolve alvo por key, nome exato ou nome parcial dentro do projeto', () => {
    const targets = [
      { key: 'fx:srv:1', targetName: 'Agente Relatório', project: 'C:\\Rel', projectName: 'Relatorio' },
      { key: 'fx:srv:2', targetName: 'Agente Vendas', project: 'C:\\Vend', projectName: 'Vendas' },
    ];
    expect(resolveHandoffTarget(targets, 'fx:srv:2')?.targetName).toBe('Agente Vendas');
    expect(resolveHandoffTarget(targets, 'agente relatorio')?.key).toBe('fx:srv:1');
    expect(resolveHandoffTarget(targets, 'Relatório', 'Relatorio')?.key).toBe('fx:srv:1');
    expect(resolveHandoffTarget(targets, 'Inexistente')).toBeUndefined();
  });

  it('interpreta retorno do agente com FX_STATUS e bloqueios', () => {
    expect(interpretDelegationResult('Conferência realizada.\n\nFX_STATUS=OK\nResumo: feito', true))
      .toMatchObject({ ok: true, text: 'Conferência realizada.\n\n\nResumo: feito' });
    expect(interpretDelegationResult('FX_STATUS=OK\nResumo: feito\nFX_STATUS=ERRO', true).ok).toBe(false);
    expect(interpretDelegationResult('FX_STATUS=OK\nResumo: feito', true)).toMatchObject({ ok: true, text: 'Resumo: feito' });
    const concluded = interpretDelegationResult('**Modelo usado:** DeepSeek\n\nFX_STATUS=CONCLUIDO\n\n**Resumo:** feito', true);
    expect(concluded.ok).toBe(true);
    expect(concluded.text).toContain('**Resumo:** feito');
    expect(concluded.text).not.toContain('FX_STATUS');
    expect(interpretDelegationResult('FX_STATUS=CONCLUÍDO\nResumo: feito', true).ok).toBe(true);
    expect(interpretDelegationResult('FX_STATUS=SUCESSO\nResumo: feito', true).ok).toBe(true);
    expect(interpretDelegationResult('FX_STATUS=ERRO\nResumo: sem permissão', true)).toMatchObject({ ok: false });
    expect(interpretDelegationResult('Resumo: não consegui acessar', true)).toMatchObject({ ok: false });
    expect(interpretDelegationResult('Resumo: feito sem status', true)).toMatchObject({ ok: false });
    expect(interpretDelegationResult('FX_STATUS=OK\nA aprovação falhou: approval request failed. Nenhuma OS foi criada.', true))
      .toMatchObject({ ok: false });
  });
});

describe('status do retorno na mesma linha do texto', () => {
  it('aceita OK e mantém ERRO como falha', () => {
    expect(interpretDelegationResult('FX_STATUS=OK Mensagem recebida.', true)).toEqual({ ok: true, text: 'Mensagem recebida.' });
    expect(interpretDelegationResult('FX_STATUS=OK\r\nResumo: feito.', true)).toEqual({ ok: true, text: 'Resumo: feito.' });
    expect(interpretDelegationResult('FX_STATUS=ERRO: sem acesso', true)).toMatchObject({ ok: false, text: 'sem acesso' });
    expect(interpretDelegationResult('FX_STATUS=OK parte 1\nFX_STATUS=ERRO parte 2', true).ok).toBe(false);
  });
  it('não confunde bloqueio, instrução repetida ou citação com conclusão', () => {
    expect(interpretDelegationResult('FX_STATUS=OK Não consegui abrir o portal.', true).ok).toBe(false);
    expect(interpretDelegationResult('FX_STATUS=OK somente se cumpriu o pedido, ou FX_STATUS=ERRO se falhou', true).ok).toBe(false);
    expect(interpretDelegationResult('Vou responder com FX_STATUS=OK no fim.', true).ok).toBe(false);
    expect(interpretDelegationResult('FX_STATUS=OK', true).ok).toBe(false);
    expect(interpretDelegationResult('FX_STATUS=OKAY pronto', true).ok).toBe(false);
  });
});

describe('recusa por modo Planejar e subagentes', () => {
  it('reconhece a recusa do diretor em delegar por estar em modo Planejar', () => {
    expect(planModeRefusal('**Ainda não enviei.** Esta conversa está em modo de planejamento, e delegar a implementação mudaria o sistema. Para sair: tire esta sessão do modo "Planejar".')).toBe(true);
    expect(planModeRefusal('Não enviei porque estou no modo de planejamento.')).toBe(true);
    expect(planModeRefusal('Encaminhei ao João e ele está executando.')).toBe(false);
  });
  it('só autoriza subagentes quando o CEO pediu explicitamente', () => {
    expect(subagentPolicy('Implementar usando opencode deepseek pago e 3 subagentes pra agilizar o trabalho')).toContain('até 3');
    expect(subagentPolicy('Implementar usando deepseek pago')).toContain('não crie subagentes');
    expect(subagentPolicy('Implementar com 3 subagentes, mas não crie subagentes')).toContain('não crie subagentes');
  });
});
