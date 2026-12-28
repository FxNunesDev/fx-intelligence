# Kit de lançamento e divulgação

Material de apoio para apresentar o FX Intelligence e atrair atenção no GitHub. Não é documentação do produto.

## 1. Roteiro do vídeo/GIF de demonstração (25–35 s)

Grave em 1280×720 ou 1920×1080, 30 fps, com o navegador em tela cheia e sem abas/notificações.

Preparação:

```sh
npm install
npm run build
npm start
```

Abra `http://localhost:4747/?mock=1` (dados fictícios, sem usar suas sessões reais). Se possível, use também uma janela
com dois computadores fictícios na **Diretoria**.

| Tempo | Cena | O que destacar |
| --- | --- | --- |
| 0–3 s | Escritório em pixel art, movimento leve das salas | “Seus agentes de IA em vários PCs, num só escritório.” |
| 3–9 s | Zoom suave nas salas por projeto (PC-ESCRITÓRIO, PC-REMOTO…) | Cada agente mostra o que está fazendo e quando precisa de você |
| 9–15 s | Clique na sala com pedido de permissão e aprovação | Aprovação humana sem sair do painel |
| 15–22 s | Painel **Diretoria**: pedido → delegação → relato | Um diretor por computador escolhe o agente e devolve o resultado |
| 22–28 s | Painel **Automações** ou **Controle de custo** | “Rodou sem erro” ≠ “resultado comprovado”; custo sob controle |
| 28–33 s | Tela final com logo + `github.com/FxNunesDev/fx-intelligence` | Chamada para testar e dar estrela |

Dicas de captura:

- Windows: Xbox Game Bar (`Win+G`) ou OBS Studio; para GIF curto, ShareX ou ScreenToGif.
- Exporte um MP4 de até 30 s para YouTube/LinkedIn/X e um GIF de até ~8–10 MB para o topo do README.
- Coloque legendas curtas em português (ou bilíngue) nos pontos principais — muita gente assiste sem som.
- Demo já incluída no repositório: `docs/screenshots/demo.gif` (30 s, 800 px) e `docs/screenshots/demo.mp4`
  (1280×720, H.264), usados no `README.md` e na landing page. Para regravar, siga o roteiro acima; o MP4 também serve
  para upload no LinkedIn, X e YouTube (legendas podem ser adicionadas na edição, se quiser).

## 2. Ajustes manuais que só o dono do repositório consegue fazer

- **Social preview:** em `Settings → General → Social preview`, faça upload de `docs/screenshots/social-preview.png`
  (1280×640, já pronto no repositório). É a imagem que aparece quando o link é compartilhado em redes sociais, Slack,
  Discord, WhatsApp etc.
- **Perfil do GitHub:** fixe o repositório `fx-intelligence` no seu perfil (Customize your pins) e, se quiser, crie um
  README de perfil apontando para ele.
- **Gravação do vídeo/GIF:** seguir o roteiro da seção 1 e adicionar ao README.

## 3. Textos prontos para divulgação

Regra em todos os canais: seja transparente sobre a origem (“construído sobre o Habblaud 1.0.5, projeto independente”) e
nunca dê a entender que o autor do Habblaud, a Anthropic, a OpenAI ou o OpenCode endossam o projeto. Leia as regras de
cada comunidade antes de postar e evite repetir o mesmo post em vários lugares no mesmo dia.

### 3.1 Hacker News — Show HN (inglês)

**Título:** `Show HN: FX Intelligence – pixel-art office to coordinate Claude Code and Codex across Windows PCs`

**Texto:**

```
I run AI coding agents (Claude Code, Codex and OpenCode) on more than one Windows machine, and I kept losing track of
which one was waiting for approval, what had actually finished, and how much each model was costing.

FX Intelligence is a local server + browser UI (Node/TypeScript, MIT) that turns each computer/project into a room in a
pixel-art virtual office. Each agent appears at a desk and shows its activity. A "director" per computer takes a
request, picks an agent, delegates, and reports back. Workers on other PCs connect over Tailscale so tasks can run on a
remote machine with per-machine pairing. There is an approval flow for permissions, a cost panel (paid models require
explicit consent), and a "verified result" view for Windows scheduled tasks instead of just exit codes.

It has no telemetry by default and listens only on localhost. The pixel-art office started from Habblaud 1.0.5 (MIT,
by Márcio Junior); this is an independent derivative focused on multi-PC orchestration and auditing. Not affiliated with
Anthropic, OpenAI or OpenCode.

Quick try (demo mode with fake agents, nothing leaves the machine):
  git clone https://github.com/FxNunesDev/fx-intelligence
  cd fx-intelligence && npm install && npm run build && npm start
  open http://localhost:4747/?mock=1

Repo: https://github.com/FxNunesDev/fx-intelligence
Landing: https://fxnunesdev.github.io/fx-intelligence/
Feedback is very welcome, especially on the multi-machine workflow and Windows/Tailscale setup.
```

### 3.2 Reddit (inglês — adaptar ao subreddit)

**Título:** `I built a pixel-art office to watch and coordinate Claude Code, Codex and OpenCode across multiple Windows PCs`

**Corpo (curto):**

```
I use Claude Code, Codex and OpenCode on a few Windows machines and got tired of tab-hopping to see who was blocked,
what had finished, and how much I was spending.

FX Intelligence is a self-hosted app (Node/TypeScript, MIT) that shows every agent as a character in a pixel-art office.
Highlights:
- One "director" per computer to receive a request, delegate and report back
- FX Workers on other Windows PCs over Tailscale
- Human approval prompt and cost limits (paid models need explicit consent)
- Windows scheduled-task verification that distinguishes "exit 0" from "verified result"
- No telemetry, localhost-only by default

It started from Habblaud 1.0.5 (MIT) — independent project, not endorsed by its author or by Anthropic/OpenAI/OpenCode.

Demo in one command (fake data):
git clone https://github.com/FxNunesDev/fx-intelligence && cd fx-intelligence && npm install && npm run build && npm start
then open http://localhost:4747/?mock=1

GitHub: https://github.com/FxNunesDev/fx-intelligence
Happy to answer questions about the architecture or the Tailscale worker setup.
```

### 3.3 LinkedIn (português)

```
Quem usa agentes de IA (Claude Code, Codex, OpenCode) em mais de um computador sabe o problema: uma janela esperando
aprovação, outra terminando uma tarefa, outra queimando crédito — e você sem visão do todo.

Criei o FX Intelligence, uma central self-hosted em pixel art que transforma cada computador e projeto em uma sala, cada
agente em um personagem e cada pedido em uma delegação rastreável.

O que ele faz:
• Diretoria com um diretor por máquina que delega e devolve o relato
• Workers em outros PCs Windows pela rede privada Tailscale
• Aprovação humana e controle de custo (modelos pagos exigem consentimento explícito)
• Automações do Windows com separação entre “rodou sem erro” e “resultado comprovado”
• Sem telemetria e escuta só no localhost por padrão

É open source (MIT), feito em TypeScript/Node. Partiu do código do Habblaud 1.0.5 (créditos no repositório), projeto
independente e sem vínculo com Anthropic, OpenAI ou OpenCode.

Se fizer sentido para o seu fluxo, deixe uma estrela no GitHub — ajuda demais a divulgar:
https://github.com/FxNunesDev/fx-intelligence
Demo e página: https://fxnunesdev.github.io/fx-intelligence/

#IA #AgentesDeIA #ClaudeCode #Codex #OpenCode #TypeScript #OpenSource
```

### 3.4 X/Twitter (thread curta, português)

```
1/ Seus agentes de IA estão espalhados por vários PCs? Criei o FX Intelligence: um escritório virtual em pixel art que
mostra Claude Code, Codex e OpenCode em tempo real, com delegação por computador, aprovação e custo.
https://github.com/FxNunesDev/fx-intelligence

2/ Cada computador/projeto vira uma sala; cada agente, um personagem. Um diretor por PC recebe o pedido, escolhe o
agente, delega e devolve o relato. Workers em outros Windows entram pela Tailscale.

3/ Sem telemetria por padrão, custo sob controle e aprovação humana. Open source (MIT), em TypeScript/Node. Partiu do
Habblaud 1.0.5, projeto independente. Teste em 1 minuto com ?mock=1 e me conte o que faltou. ⭐
```

### 3.5 TabNews / dev.to (português)

Títulos sugeridos:

- “Como coordenei Claude Code, Codex e OpenCode em vários PCs com um escritório em pixel art”
- “FX Intelligence: central open source para agentes de IA em vários computadores”

Estrutura do artigo: problema (agentes espalhados/custo/aprovações) → o que construí → arquitetura em 3 parágrafos
(servidor Node sem dependências de runtime, UI no navegador, workers via Tailscale) → decisões de privacidade e custo →
como testar com `?mock=1` → créditos ao Habblaud 1.0.5 → chamada para estrela/feedback com o link do repositório.

### 3.6 Product Hunt

**Tagline:** `Your AI agents, all in one pixel-art office.`

**Descrição curta:** `Coordinate Claude Code, Codex and OpenCode across Windows PCs: live office, directors, approvals,
cost control and Tailscale workers. Open source, local-first.`

### 3.7 Listas awesome e comunidades

- Abra um PR adicionando o projeto em listas relevantes (ex.: `awesome-claude-code`, `awesome-codex`, `awesome-ai-agents`)
  seguindo o formato e os critérios de cada lista.
- Compartilhe em comunidades de Claude Code/Codex/OpenCode e grupos locais de dev — uma vez, com contexto e sem spam.
- Se o autor do Habblaud divulgar derivados ou tiver espaço na comunidade, pergunte educadamente se ele quer conhecer o
  projeto; não peça endosso e deixe claro que é independente.

## 4. Depois de publicar

- Responda rapidamente issues e comentários nas primeiras 24–48 h.
- Use as Discussões para dúvidas e “mostre seu setup”.
- Publique releases pequenas e frequentes com notas claras no CHANGELOG.
- Acompanhe as métricas de tráfego em `Insights → Traffic` para descobrir de onde vêm as visitas.
- Nada de comprar estrelas, bots ou divulgação repetitiva em massa: além de poder violar as regras do GitHub, não gera
  usuários reais.
