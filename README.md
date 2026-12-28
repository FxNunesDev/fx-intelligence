<p align="center">
  <img src="client/public/assets/brand/fx-intelligence.png" width="260" alt="FX Intelligence" />
</p>

<p align="center">
  <b>Central para coordenar agentes de IA em vários computadores Windows.</b><br />
  Claude Code, Codex e OpenCode no mesmo escritório virtual, com diretores, limites de custo e aprovação humana.
</p>

<p align="center"><b>Português</b> · <a href="README.en.md">English</a> · <a href="https://fxnunesdev.github.io/fx-intelligence/">Site</a> · <a href="https://github.com/FxNunesDev/fx-intelligence/discussions">Discussões</a></p>

<p align="center">
  <a href="https://github.com/FxNunesDev/fx-intelligence/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/FxNunesDev/fx-intelligence/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="Node.js 22.12+" src="https://img.shields.io/badge/node-%E2%89%A522.12-5fa04e?logo=node.js&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white" />
  <img alt="Licença MIT" src="https://img.shields.io/badge/licen%C3%A7a-MIT-f08a3c" />
  <a href="https://github.com/FxNunesDev/fx-intelligence/stargazers"><img alt="Estrelas no GitHub" src="https://img.shields.io/github/stars/FxNunesDev/fx-intelligence?style=social" /></a>
</p>

![Escritório do FX Intelligence com salas por computador, agentes trabalhando e um pedido de aprovação](docs/screenshots/fx-escritorio.png)

<p align="center">
  <img src="docs/screenshots/demo.gif" width="800" alt="Demonstração do FX Intelligence: Diretoria, escritório ao vivo e Automações no modo de demonstração" /><br />
  <sub>Demonstração de 30 s (<a href="docs/screenshots/demo.mp4">vídeo em MP4</a>) gerada no modo <code>?mock=1</code>, com dados fictícios.</sub>
</p>

## O problema

Quem usa agentes de IA em mais de um computador perde a visão do todo: qual agente está parado esperando resposta, quem
já entregou, quanto cada modelo custa e se a rotina agendada de ontem realmente terminou. O FX Intelligence junta isso em
uma tela e deixa você agir dali.

## O que ele faz

| Recurso | Para que serve |
| --- | --- |
| **Escritório ao vivo** | Cada computador e projeto é uma sala; cada agente mostra o que está fazendo e quando precisa de você |
| **Diretoria** | Um diretor por computador recebe o pedido, escolhe o agente, delega e devolve um relato |
| **FX Workers** | Executam tarefas em outros PCs Windows pela rede privada Tailscale, com pareamento por máquina |
| **Automações** | Reúne as tarefas agendadas do Windows e separa "rodou sem erro" de "o resultado foi comprovado" |
| **Sala de Reunião** ¹ | Debate entre diretores e especialistas com limite de rodadas, tempo e custo, terminando em decisões e ata |
| **Especialistas** ¹ | Perfis de investigação, implementação e revisão, autorizados por computador e projeto |
| **Conhecimento** ¹ | Consulta somente leitura às notas Obsidian que você autorizar |
| **Controle de custo** | Modelos gratuitos por padrão; os pagos exigem consentimento explícito, conferido no servidor |

¹ Vem desligado. Veja [Configuração](#configuração).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/fx-diretoria.png" alt="Painel da Diretoria com um diretor por computador" /></td>
    <td width="50%"><img src="docs/screenshots/fx-automacoes.png" alt="Painel de Automações com resultado técnico e resultado comprovado" /></td>
  </tr>
  <tr>
    <td><b>Diretoria:</b> um responsável por computador.</td>
    <td><b>Automações:</b> resultado técnico e resultado comprovado lado a lado.</td>
  </tr>
</table>

As imagens usam dados fictícios e podem ser refeitas com `node scripts/fx-shots.mjs`.

## Começar

Precisa do Node.js 22.12 ou mais recente.

```sh
git clone https://github.com/FxNunesDev/fx-intelligence.git
cd fx-intelligence
npm install
npm run build
npm start
```

Abra <http://localhost:4747>. Para conhecer sem usar suas sessões, abra <http://localhost:4747/?mock=1>.

Para responder permissões e mandar mensagens às sessões do Claude Code pelo escritório, instale os plugins com
`npm run mod:install`. Codex, celular, Docker e temas estão no [manual](docs/manual/pt-BR.md).

### Adicionar outro computador

1. Instale o [Tailscale](https://tailscale.com) nos dois computadores, na mesma rede.
2. No computador remoto, instale e autentique o OpenCode.
3. No painel **FX Workers**, baixe o pacote do Worker e gere o código de pareamento, válido por dez minutos.
4. No computador remoto, extraia o pacote, rode `install.ps1` e informe o endereço e o código.

> [!WARNING]
> Parear um Worker permite que o painel **execute tarefas de IA naquele computador** com as permissões do usuário do
> Windows. No modo de execução, o Codex roda sem sandbox e sem pedir aprovação, e o Claude Code aceita edições
> automaticamente. Use o modo de planejamento para só leitura, pareie apenas máquinas suas e prefira uma conta do
> Windows sem privilégios de administrador.

## Configuração

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `FX_PORT` | `4747` | Porta do painel |
| `FX_OPENCODE_URL` | — | Endereço do servidor OpenCode local |
| `FX_PROJECT_CATALOG_ENABLED` | `0` | Cadastro de projetos e locais autorizados |
| `FX_PROJECT_INTEGRATION_ENABLED` | `0` | Usa o cadastro nos encaminhamentos (exige o cadastro ligado) |
| `FX_SPECIALISTS_ENABLED` | `0` | Especialistas |
| `FX_MEETINGS_ENABLED` | `0` | Sala de Reunião |
| `FX_KNOWLEDGE_ENABLED` | `0` | Consulta ao Obsidian, com `FX_KNOWLEDGE_ROOT` e `FX_KNOWLEDGE_SCOPES_FILE` |
| `FX_UPDATE_CHECK` | `1` | Consulta versões novas no GitHub |
| `FX_WORLD` | `1` | Cliente do World, inativo até você criar uma conta |

A lista completa está em [server/README.md](server/README.md).

## Privacidade e segurança

O painel aceita conexões só do próprio computador, por padrão, e não tem telemetria. O que sai da máquina:

| Destino | O que vai | Como desligar |
| --- | --- | --- |
| `api.github.com` | Consulta anônima de versão nova | `FX_UPDATE_CHECK=0` |
| `api.deepseek.com` | Sua chave da DeepSeek, para consultar o saldo. Só se ela existir em `DEEPSEEK_API_KEY` ou no OpenCode | Remover a chave |
| Workers pareados | Pedidos, anexos e respostas das tarefas, pela rede Tailscale | Revogar o Worker |
| `server.habblaud.com` | [Dados do World](docs/world/privacidade.md), só depois de criar conta. É um serviço de terceiros | `FX_WORLD=0` |

As ferramentas de IA continuam falando com os próprios provedores. Para relatar uma falha, veja [SECURITY.md](SECURITY.md).

## Desenvolvimento

```sh
npm run dev         # servidor e página com recarga
npm run typecheck
npm test
npm run build
```

O CI roda tipos, testes e build no Windows e no Linux. Comece por [ARQUITETURA.md](docs/ARQUITETURA.md), que traz também
os limites conhecidos, e por [CONTRIBUTING.md](CONTRIBUTING.md).

## Apoie o projeto

Se o FX Intelligence economiza seu tempo, deixe uma ⭐ no GitHub — isso ajuda outras pessoas a encontrarem o projeto:

[![Dê uma estrela no GitHub](https://img.shields.io/github/stars/FxNunesDev/fx-intelligence?style=social)](https://github.com/FxNunesDev/fx-intelligence/stargazers)

Dúvidas, ideias e configurações: use as [Discussões](https://github.com/FxNunesDev/fx-intelligence/discussions).
Encontrou um problema? [Abra uma issue](https://github.com/FxNunesDev/fx-intelligence/issues).

## Créditos e licença

Desenvolvido por [Felipe Nunes](https://github.com/FxNunesDev). O escritório em pixel art partiu do código do
[Habblaud](https://github.com/marmottajr/habblaud) 1.0.5, de Márcio Junior; detalhes em [NOTICE.md](NOTICE.md).

Licença [MIT](LICENSE). Projeto independente, sem vínculo com Anthropic, OpenAI ou OpenCode.
