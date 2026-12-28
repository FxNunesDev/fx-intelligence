# Changelog

Mudanças visíveis para quem usa o FX Intelligence. O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/)
e as versões seguem o [SemVer](https://semver.org/lang/pt-BR/). O histórico anterior ao projeto está no
[CHANGELOG do Habblaud](https://github.com/marmottajr/habblaud/blob/v1.0.5/CHANGELOG.md).

## [Não lançado]

## [1.0.0] - 2026-12-28

Primeira versão pública, construída sobre o Habblaud 1.0.5.

### Adicionado

- **Diretoria:** um diretor por computador, com fila de mensagens, delegação a agentes, encaminhamento entre diretores e
  relato do resultado.
- **FX Workers:** execução em outros computadores Windows pela rede Tailscale, com pareamento por máquina e atualização
  automática quando não há sessão ativa.
- **Automações:** inventário do Agendador de Tarefas do Windows e verificação do resultado por evidência.
- **Sala de Reunião, Especialistas, Cadastro de projetos e Conhecimento Obsidian**, desligados por padrão.
- **OpenCode** no escritório, com catálogo de modelos e controle de custo.
- **Conversas:** uma tela para falar com os agentes de todos os computadores.
- Registro de auditoria dos encaminhamentos, aceites, recusas e retornos.

### Alterado

- Plugins, serviço, contêiner e comando passam a se chamar `fx-intelligence`. As variáveis `HABBLAUD_*`, a pasta
  `~/.habblaud` e as preferências do navegador são migradas. Quem tinha os plugins `habblaud*` deve removê-los no
  Claude Code (`claude plugin marketplace remove habblaud`) antes de rodar `npm run mod:install`.
