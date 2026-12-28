<p align="center">
  <img src="client/public/assets/brand/fx-intelligence.png" width="260" alt="FX Intelligence" />
</p>

<p align="center">
  <b>A control center for AI agents running on several Windows computers.</b><br />
  Claude Code, Codex and OpenCode in one virtual office, with directors, cost limits and human approval.
</p>

<p align="center"><a href="README.md">Português</a> · <b>English</b> · <a href="https://fxnunesdev.github.io/fx-intelligence/">Website</a> · <a href="https://github.com/FxNunesDev/fx-intelligence/discussions">Discussions</a></p>

![FX Intelligence office with one room per computer, agents at work and an approval request](docs/screenshots/fx-escritorio.png)

<p align="center">
  <img src="docs/screenshots/demo.gif" width="800" alt="FX Intelligence demo: Directors, live office and Automations in demo mode" /><br />
  <sub>30-second demo (<a href="docs/screenshots/demo.mp4">MP4 video</a>) rendered in demo mode (<code>?mock=1</code>) with fake data.</sub>
</p>

## What it does

| Feature | Purpose |
| --- | --- |
| **Live office** | Each computer and project is a room; each agent shows what it is doing and when it needs you |
| **Directors** | One director per computer takes the request, picks an agent, delegates and reports back |
| **FX Workers** | Run tasks on other Windows PCs over a private Tailscale network, paired per machine |
| **Automations** | Lists Windows scheduled tasks and separates "ran without error" from "the result was verified" |
| **Meeting room** ¹ | Debate between directors and specialists with round, time and cost limits, ending in decisions and minutes |
| **Specialists** ¹ | Investigation, implementation and review profiles, authorized per computer and project |
| **Knowledge** ¹ | Read-only search over the Obsidian notes you authorize |
| **Cost control** | Free models by default; paid ones need explicit consent, checked on the server |

¹ Off by default: `FX_MEETINGS_ENABLED`, `FX_SPECIALISTS_ENABLED`, `FX_KNOWLEDGE_ENABLED`.

## Getting started

Requires Node.js 22.12 or newer.

```sh
git clone https://github.com/FxNunesDev/fx-intelligence.git
cd fx-intelligence
npm install
npm run build
npm start
```

Open <http://localhost:4747>, or <http://localhost:4747/?mock=1> for a demo with made-up agents. The
[manual](docs/manual/en.md) covers plugins, Codex, phone access, Docker and themes.

> [!WARNING]
> Pairing a Worker lets the panel **run AI tasks on that computer** with the Windows user's permissions. In build mode,
> Codex runs without its sandbox and without asking for approval, and Claude Code accepts edits automatically. Use plan
> mode for read-only work, and pair only machines you own.

## Privacy

By default the panel only accepts connections from the same computer, and there is no telemetry. What leaves the machine:

| Destination | What is sent | How to turn it off |
| --- | --- | --- |
| `api.github.com` | Anonymous check for a new version | `FX_UPDATE_CHECK=0` |
| `api.deepseek.com` | Your DeepSeek key, to read the balance. Only if it exists in `DEEPSEEK_API_KEY` or in OpenCode | Remove the key |
| Paired Workers | Task prompts, attachments and answers, over Tailscale | Revoke the Worker |
| `server.habblaud.com` | [World data](docs/world/privacidade.md), only after you create an account. Third-party service | `FX_WORLD=0` |

## Support the project

If FX Intelligence saves you time, please give it a ⭐ on GitHub — it helps other people find the project:

[![Star FX Intelligence on GitHub](https://img.shields.io/github/stars/FxNunesDev/fx-intelligence?style=social)](https://github.com/FxNunesDev/fx-intelligence/stargazers)

Questions, ideas and setups: use [Discussions](https://github.com/FxNunesDev/fx-intelligence/discussions).
Found a bug? [Open an issue](https://github.com/FxNunesDev/fx-intelligence/issues).

## Credits and license

Built by [Felipe Nunes](https://github.com/FxNunesDev). The pixel-art office started from the code of
[Habblaud](https://github.com/marmottajr/habblaud) 1.0.5, by Márcio Junior; see [NOTICE.md](NOTICE.md).
[MIT](LICENSE) license. Independent project, not affiliated with Anthropic, OpenAI or OpenCode.
