/** Imagens incorporadas ao turno. Não aceita caminhos locais ou URLs externas. */
export interface PromptImage { uri: string; name?: string }

/** Arquivos gerais são incorporados como dados, nunca como caminhos ou URLs externas. */
export const PROMPT_DOCUMENT_MAX_BYTES = 4 * 1024 * 1024;
export function isPromptDocument(uri: string): boolean {
  return /^data:(?!image\/)[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/i.test(uri);
}

export function parsePromptImages(raw: unknown): PromptImage[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 4) return undefined;
  const images: PromptImage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return undefined;
    const { uri, name } = item as Record<string, unknown>;
    if (typeof uri !== 'string') return undefined;
    const image = uri.length <= 1_300_000 && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(uri);
    const document = uri.length <= Math.ceil(PROMPT_DOCUMENT_MAX_BYTES * 4 / 3) + 100 && isPromptDocument(uri)
      && typeof name === 'string' && !!name.trim();
    if (!image && !document) return undefined;
    images.push({ uri, ...(typeof name === 'string' && name.trim() ? { name: name.trim().slice(0, 160) } : {}) });
  }
  if (images.reduce((total, file) => total + file.uri.length, 0) > 7_500_000) return undefined;
  return images;
}
