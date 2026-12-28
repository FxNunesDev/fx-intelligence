// Ponte para a Tela Conversas enviar mensagens ao diretor usando o mesmo fluxo do painel Diretoria
// (montagem de contexto, autonomia, parser de delegação, relato e acompanhamento).
export type DirectorSendResult = { ok: true } | { ok: false; error: string };
import type { PromptImage } from '../../../shared/prompt-images';
export type DirectorSendHandler = (directorId: string, text: string, onQueued?: () => void, files?: PromptImage[]) => Promise<DirectorSendResult>;

let handler: DirectorSendHandler | null = null;
let retryHandler: ((directorId: string, itemId: string) => Promise<void>) | undefined;
let editor: ((id: string, onSaved: () => void) => HTMLElement | undefined) | undefined;
export type DirectorDelegationResult = { ok: true } | { ok: false; error: string };
type DirectorDelegationAction = (directorId: string, delegationId: string) => Promise<DirectorDelegationResult>;
let confirmDelegationHandler: DirectorDelegationAction | undefined;
let cancelDelegationHandler: DirectorDelegationAction | undefined;

export function registerDirectorEditor(fn: (id: string, onSaved: () => void) => HTMLElement | undefined): void { editor = fn; }
export function directorModelEditor(id: string, onSaved: () => void): HTMLElement | undefined { return editor?.(id, onSaved); }

export function registerDirectorSendHandler(fn: DirectorSendHandler): void {
  handler = fn;
}
export function registerDirectorRetryHandler(fn: (directorId: string, itemId: string) => Promise<void>): void { retryHandler = fn; }
export function retryDirectorMessage(directorId: string, itemId: string): void { void retryHandler?.(directorId, itemId); }
export function registerDirectorDelegationHandlers(confirm: DirectorDelegationAction, cancel: DirectorDelegationAction): void {
  confirmDelegationHandler = confirm;
  cancelDelegationHandler = cancel;
}
export async function confirmDirectorDelegation(directorId: string, delegationId: string): Promise<DirectorDelegationResult> {
  return confirmDelegationHandler ? confirmDelegationHandler(directorId, delegationId)
    : { ok: false, error: 'A Diretoria ainda não terminou de carregar. Tente novamente em instantes.' };
}
export async function cancelDirectorDelegation(directorId: string, delegationId: string): Promise<DirectorDelegationResult> {
  return cancelDelegationHandler ? cancelDelegationHandler(directorId, delegationId)
    : { ok: false, error: 'A Diretoria ainda não terminou de carregar. Tente novamente em instantes.' };
}

/** Abre a configuração compartilhada do diretor a partir de outra tela. */
export function openDirectorPanel(target: EventTarget, directorId: string, edit = false): void {
  if (!directorId.trim()) return;
  target.dispatchEvent(new CustomEvent('fx:open-director', { detail: { directorId, edit } }));
}

export async function sendDirectorMessage(directorId: string, text: string, onQueued?: () => void, files?: PromptImage[]): Promise<DirectorSendResult> {
  if (!handler) return { ok: false, error: 'A Diretoria ainda não terminou de carregar. Tente novamente em instantes.' };
  return files?.length ? handler(directorId, text, onQueued, files) : handler(directorId, text, onQueued);
}
