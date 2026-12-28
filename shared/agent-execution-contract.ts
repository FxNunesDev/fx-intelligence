/** Instrução aplicada a turnos de executores; a coordenação pertence à Diretoria. */
export function agentExecutionPrompt(prompt: string): string {
  return [
    '[EXECUÇÃO DO AGENTE]',
    'Execute e confira pessoalmente o pedido recebido. Não encaminhe a tarefa a outro agente ou diretor e não crie subagentes.',
    'Se houver impedimento, informe o motivo concreto e o que ficou pendente. Não afirme que alguém recebeu, executou ou concluiu sem confirmação registrada pelo painel.',
    '', prompt,
  ].join('\n');
}
