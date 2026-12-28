/** Somente tarefas atuais ocupam um personagem no escritório e no cabeçalho. */
export function isPresentWorkerTask(state: string): boolean {
  return state === 'starting' || state === 'working' || state === 'waiting';
}
