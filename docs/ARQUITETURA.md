# Arquitetura

O FX Intelligence é um servidor Node.js sem dependências de runtime, uma página em TypeScript/Canvas e, opcionalmente,
um agente PowerShell (FX Worker) em cada computador Windows remoto.

```mermaid
flowchart LR
  subgraph central["Computador central"]
    UI["Página<br/>client/"] <-->|"HTTP e SSE em 127.0.0.1:4747"| API["Servidor<br/>server/"]
    API --> SRC["Sessões locais<br/>Claude Code, Codex, OpenCode"]
    API --> DATA[("Dados locais<br/>~/.fx-intelligence")]
    API --> GW["Gateway HTTPS<br/>porta 4752"]
  end
  subgraph remoto["Computador remoto"]
    W["FX Worker<br/>workers/windows/"] --> ENG["OpenCode, Codex<br/>ou Claude Code"]
  end
  W -->|"rede Tailscale"| GW
```

## Pastas

| Pasta | Responsabilidade |
| --- | --- |
| `client/src/world`, `client/src/art` | Simulação e desenho do escritório |
| `client/src/ui` | Painéis: conversas, diretores, reuniões, especialistas, automações, Workers |
| `server/sources` | Leitura das sessões de cada ferramenta |
| `server/directors` | Diretores, filas, encaminhamentos e validação de modelo e custo |
| `server/meetings` | Sala de Reunião: rodadas, limites, decisões e ata |
| `server/specialists` | Perfis, autorização por computador e projeto, execução sob demanda |
| `server/automations` | Inventário do Agendador de Tarefas e verificação de evidências |
| `server/projects` | Cadastro de projetos e locais autorizados |
| `server/knowledge` | Busca somente leitura em notas Obsidian autorizadas |
| `server/workers`, `workers/windows` | Gateway, pareamento, atualização e o agente remoto |
| `server/audit` | Registro de encaminhamentos, aceites, recusas e retornos |
| `shared` | Contratos e regras puras usados pelos dois lados |
| `mod` | Plugins do Claude Code e hook do Codex |

## Decisões

- **Recursos sensíveis nascem desligados.** Reuniões, Especialistas, Cadastro de projetos e Conhecimento dependem de
  uma variável `FX_*_ENABLED=1`.
- **O servidor decide, não a página.** Modelo, custo, projeto e computador são validados antes de executar.
  Modelos pagos exigem consentimento explícito.
- **Pareamento preso à máquina.** O código expira em dez minutos, vale uma vez e só para o computador e o IP Tailscale
  escolhidos. O painel guarda apenas o hash do token; no Worker, o token é protegido pelo Windows (DPAPI).
- **Evidência antes de sucesso.** Uma automação só aparece como concluída quando o arquivo esperado comprova a janela;
  ausência, atraso ou `dry-run` aparecem com o motivo.

## Limites conhecidos

- A base herdada é a do Habblaud 1.0.5. Mudanças posteriores daquele projeto não estão incluídas.
- O FX Worker existe só para Windows.
- `client/src/ui/conversation-hub.ts` e `client/src/ui/directors.ts` são grandes demais e devem ser divididos.
- Os nomes `NOTEBOOK`, `SRV`, `PC-REMOTO` e `PC ESCRITORIO` das salas ainda são fixos no código.
