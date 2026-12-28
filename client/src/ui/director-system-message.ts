import { tr } from '../../../shared/i18n';
import { h } from './dom';

/** Mantém o histórico íntegro e recolhe o diagnóstico repetido na apresentação. */
export function directorSystemMessage(text: string): HTMLElement {
  const forwarding = /^Encaminhando para (.+)\. Aguardando confirmação\.$/.exec(text);
  if (forwarding) return h('p', { text: tr('Encaminhando para {0}. Aguardando confirmação.', [forwarding[1]]) });
  const working = /^(.+) está em execução\. Aguardando resposta\.$/.exec(text);
  if (working) return h('p', { text: tr('{0} está em execução. Aguardando resposta.', [working[1]]) });
  const activity = /^(.+) registrou nova atividade\. Aguardando resposta\.$/.exec(text);
  if (activity) return h('p', { text: tr('{0} registrou nova atividade. Aguardando resposta.', [activity[1]]) });
  const cancelled = /^Delegação para (.+) cancelada\.$/.exec(text);
  if (cancelled) return h('p', { text: tr('Delegação para {0} cancelada.', [cancelled[1]]) });
  const failure = /^Falha na delegação para (.+?):\s*([\s\S]+)$/.exec(text);
  if (failure) return h('div', {},
    h('p', { text: `${tr('Falhou')} · ${failure[1]}` }),
    h('details', {}, h('summary', { text: tr('Ver detalhes') }), h('p', { text: failure[2] })),
  );
  const match = /^A delegação para (.+?) falhou: Entrega não confirmada\.\s*([\s\S]+)$/.exec(text);
  if (!match) return h('p', { text });
  return h('div', {},
    h('p', { text: tr('{0} respondeu, mas a tarefa continua pendente.', [match[1]]) }),
    h('details', {}, h('summary', { text: tr('Ver detalhes') }), h('p', { text: match[2] })),
  );
}
