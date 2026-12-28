export type ConversationListView = 'main' | 'history' | 'delegations' | 'verify';

export function normalizeConversationSearch(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim();
}

export function conversationVisible(view: ConversationListView, flags: {
  main: boolean; delegated: boolean; verify: boolean; selected: boolean;
}): boolean {
  if (view === 'history') return true;
  if (view === 'delegations') return flags.delegated;
  if (view === 'verify') return flags.verify || flags.selected;
  return flags.main;
}
