import { describe, expect, it, vi } from 'vitest';
import { directorModelEditor, openDirectorPanel, registerDirectorEditor, registerDirectorSendHandler, sendDirectorMessage } from './director-chat';

describe('conversa com diretor', () => {
  it('solicita o editor do diretor correto em qualquer computador sem salvar ao abrir', () => {
    const saved = vi.fn();
    const form = {} as HTMLElement;
    const editor = vi.fn(() => form);
    registerDirectorEditor(editor);
    for (const pc of ['local', 'SERVIDOR', 'PC-REMOTO', 'PC-ESCRITORIO']) {
      expect(directorModelEditor(pc, saved)).toBe(form);
      expect(editor).toHaveBeenLastCalledWith(pc, saved);
    }
    expect(saved).not.toHaveBeenCalled();
  });
  it('abre o diretor selecionado diretamente na configuração quando solicitado', () => {
    const target = new EventTarget();
    const listener = vi.fn();
    target.addEventListener('fx:open-director', listener);
    openDirectorPanel(target, 'local', true);
    expect(listener.mock.calls[0][0].detail).toEqual({ directorId: 'local', edit: true });
    openDirectorPanel(target, '');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('mantém o envio de texto no mesmo fluxo da Diretoria', async () => {
    const send = vi.fn(async () => ({ ok: true as const }));
    registerDirectorSendHandler(send);
    const queued = vi.fn();
    await expect(sendDirectorMessage('local', 'Olá', queued)).resolves.toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith('local', 'Olá', queued);
  });
  it('encaminha as imagens ao diretor selecionado', async () => {
    const send = vi.fn(async () => ({ ok: true as const }));
    registerDirectorSendHandler(send);
    const files = [{ uri: 'data:image/png;base64,YWJj', name: 'tela.png' }];
    await sendDirectorMessage('local', 'Analise', undefined, files);
    expect(send).toHaveBeenCalledWith('local', 'Analise', undefined, files);
  });
});
