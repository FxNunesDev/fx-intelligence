FX Worker Windows — Atualização automática pelo FX

O painel oferece "Atualizar Worker" para computadores online e sem tarefas ativas. A transferência ocorre pelo gateway HTTPS privado já pareado. O FX verifica os hashes dos três scripts e preserva worker.json, pareamento e credenciais locais do OpenCode.

Para tarefas com o motor Codex, este PC precisa do Codex CLI instalado e autenticado. O Worker procura o binário do app Codex/ChatGPT instalado (Appx, processo em execução ou registro), em `%LOCALAPPDATA%\OpenAI\Codex\bin`, no PATH, em `FX_CODEX_BIN` e nas cópias do usuário; escolhe a versão mais nova que tenha `codex-code-mode-host.exe` ao lado. Sem ele, o painel mostra "Codex não detectado" e mantém apenas o OpenCode.

Para instalações já existentes, faça esta migração uma única vez no próprio computador remoto, com a mesma conta Windows usada para instalar o Worker. Em versões futuras, use “Atualizar Worker” no painel FX.

No PowerShell do computador remoto:
$downloads = "$env:USERPROFILE\Downloads"
& "$env:ProgramFiles\Tailscale\tailscale.exe" file get $downloads
Expand-Archive "$downloads\FX-Worker-Windows.zip" "$downloads\FX-Worker-Windows" -Force
Set-Location "$downloads\FX-Worker-Windows"
.\update-worker.ps1

O atualizador reinicia somente a tarefa do FX Worker deste usuário e deve ser executado quando ela estiver ociosa. Não execute a tarefa na conta de outro usuário Windows.
