// Conhecimento local do Obsidian (server/knowledge/): tipos compartilhados da API somente leitura.
// Sem embeddings, sem chamadas externas e sem escrita no cofre.

export type KnowledgeConfidence = 'high' | 'medium' | 'none';

export type KnowledgeUnavailableReason =
  | 'disabled'
  | 'root_missing'
  | 'root_unreadable'
  | 'scopes_missing'
  | 'scopes_invalid'
  | 'unavailable';

export interface KnowledgeStatus {
  enabled: boolean;
  available: boolean;
  rootOk: boolean;
  notesIndexed: number;
  lastIndexAt?: number;
  /** Prefixos relativos autorizados (nunca caminhos absolutos). */
  scopes: string[];
  reason?: KnowledgeUnavailableReason;
}

/** Diagnóstico agregado sem caminhos, títulos ou conteúdo de notas. */
export interface KnowledgeDiagnostics {
  enabled: boolean;
  available: boolean;
  reason?: KnowledgeUnavailableReason;
  lastIndexAt?: number;
  notesIndexed: number;
  scopes: Array<{ number: number; notesIndexed: number }>;
}

export interface KnowledgeHit {
  id: string;
  title: string;
  /** Caminho relativo ao cofre, com barras '/'. */
  path: string;
  project?: string;
  computer?: string;
  updatedAt: number;
  score: number;
  confidence: KnowledgeConfidence;
  snippet: string;
}

export interface KnowledgeSearchQuery {
  q: string;
  project?: string;
  computer?: string;
  limit?: number;
}

export interface KnowledgeSearchResponse {
  available: boolean;
  reason?: KnowledgeUnavailableReason;
  query: string;
  project?: string;
  computer?: string;
  results: KnowledgeHit[];
  total: number;
  truncated: boolean;
}

export interface KnowledgeContextQuery {
  q: string;
  project: string;
  computer: string;
  /** Modo econômico do diretor: menos notas e orçamento menor. */
  economy?: boolean;
  /** Identificador do destino real do modelo. Ausência bloqueia o contexto. */
  destination?: string;
}

export function knowledgeModelDestination(engine: string, provider: string | undefined, model: string): string {
  const eng = engine.trim().toLowerCase();
  const prov = (provider ?? '').trim().toLowerCase();
  const mod = model.trim().toLowerCase();
  if (!eng || !mod) return '';
  // Codex e Claude usam o próprio nome como provedor quando o diretor não informa outro; OpenCode exige o provedor.
  if (eng === 'codex' || eng === 'claude') return `${eng}:${prov || eng}:${mod}`;
  if (!prov) return '';
  return `${eng}:${prov}:${mod}`;
}

export interface KnowledgeCitation {
  path: string;
  title: string;
  project?: string;
  computer?: string;
  updatedAt: number;
}

export interface KnowledgeContextResponse {
  available: boolean;
  reason?: KnowledgeUnavailableReason;
  /** Bloco pronto para o prompt, já limitado e com citações por caminho relativo. */
  text: string;
  citations: KnowledgeCitation[];
  truncated: boolean;
}
