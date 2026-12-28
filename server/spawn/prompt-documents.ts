import { randomUUID } from 'node:crypto';
import { isPromptDocument, type PromptImage } from '../../shared/prompt-images';
import { attachmentsRoot, promptWithAttachments, pruneAttachments, writeAttachments, type Attachment } from './attachments';

/** Separa imagens para o motor e grava documentos no computador que executa o turno. */
export function preparePromptDocuments(text: string, files: readonly PromptImage[] = []): { text: string; images: PromptImage[] } {
  const images: PromptImage[] = [];
  const documents: Attachment[] = [];
  for (const file of files) {
    if (!isPromptDocument(file.uri)) { images.push(file); continue; }
    const comma = file.uri.indexOf(',');
    documents.push({ name: file.name || 'arquivo', type: 'application/octet-stream', data: Buffer.from(file.uri.slice(comma + 1), 'base64') });
  }
  const root = attachmentsRoot();
  if (documents.length) pruneAttachments(root);
  const paths = documents.length ? writeAttachments(root, randomUUID(), documents) : [];
  return { text: promptWithAttachments(text, paths), images };
}
