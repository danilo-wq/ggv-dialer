# GGV Dialer — Power Dialer para WhatsApp Web

Extensão Chrome que injeta um **power-dialer** dentro do WhatsApp Web. SDR cola uma lista `nome,telefone`, clica ▶, e a extensão origina chamadas sequenciais via OpenWA local. **A chamada é disparada pelo próprio WhatsApp Web** — sem Wavoip, sem Z-API, sem Meta Business API oficial.

## Como funciona

```
SDR clica ícone da extensão (ou Ctrl+Shift+L) → painel lateral abre
SDR cola lista nome,telefone → clica "Carregar lista"
SDR clica ▶ Iniciar power dialer
↓
Extensão (background.js) → POST http://localhost:2785/api/sessions/{id}/calls/outgoing
↓
OpenWA (PACHEADO, branch feat/call-outgoing) faz pupPage.evaluate() no WA Web
↓
JS injetado chama Store.Cmd.call(jid, 'voice') ← MESMO path do clique no botão 📞
↓
WhatsApp Web origina chamada P2P do chip business do SDR
Cliente atende como qualquer chamada de voz do WhatsApp
SDR clica "✓ Chamada encerrada — próximo" → próximo contato da fila
```

## Pré-requisitos

1. **OpenWA patcheado** rodando em `localhost:2785` (branch `feat/call-outgoing`)
2. **Sessão WhatsApp Web iniciada** (escaneou QR)
3. **Chrome** com a extensão carregada em modo dev

## Instalação da extensão

1. `chrome://extensions` → ativa **Modo do desenvolvedor**
2. **Carregar sem compactação** → seleciona `C:\Users\Danilo\Desktop\ggv-dialer-ext`
3. Clica no ícone do **puzzle 🧩** → fixa "GGV Dialer" na barra
4. Abre `https://web.whatsapp.com` (se não estiver aberto)
5. Clica no ícone da GGV Dialer → painel lateral abre

## Uso

1. No painel, clique **⚙ Configuração**:
   - **OpenWA URL**: `http://localhost:2785`
   - **Sessão**: nome da sessão WA (ex: `ggv-main`)
   - **API Key**: seu token do OpenWA (se configurou autenticação)
2. Clique **Salvar config**
3. Cole lista CSV no campo de texto (1 por linha: `Nome,5511999999999`)
4. Clique **Carregar lista**
5. Clique **▶ Iniciar power dialer** (ou clique no botão 📞 de um contato só)
6. Quando a chamada encerrar, clique **✓ Chamada encerrada — próximo**

## Como instalar o OpenWA patcheado

```bash
cd "C:/Users/Danilo/Desktop/openwa-fork"
git checkout feat/call-outgoing
npm install
npm run build
cd docker
docker compose up -d --build
```

## Endpoints

### `POST /api/sessions/:sessionId/calls/outgoing`

```json
{
  "phone": "5511999999999",
  "video": false
}
```

**Resposta 200:**
```json
{ "success": true, "callId": "1716234567890-abc123" }
```

**Respostas de erro:**
- `400` — telefone inválido ou sessão não iniciada
- `403` — WhatsApp recusou (rate-limit, ban, internal error)
- `409` — Engine não está ready
- `501` — Engine não suporta outgoing calls (ex: Baileys)

## Arquitetura

| Arquivo | Responsabilidade |
|---|---|
| `manifest.json` | MV3, sem popup, com atalho Ctrl+Shift+L |
| `content.js` | Painel lateral + power dialer + estados |
| `background.js` | Service worker: toggle via ícone + chama OpenWA via fetch |
| `icons/` | Ícones GGV (navy + mint) |

## Status das chamadas

A extensão **não detecta automaticamente** o fim da chamada (faria precisa de MutationObserver no WA Web, que é frágil). O SDR precisa clicar **✓ Chamada encerrada — próximo** quando a ligação acabar.

No OpenWA você tem os eventos `call.accepted`, `call.rejected`, `call.missed` que detectam isso automaticamente — dá pra evoluir pra polling ou webhook OpenWA → extensão no futuro.

## ⚠️ Limitações conhecidas

- **Detecção de fim de chamada é manual** — SDR clica botão (sem auto-próximo)
- **Números precisam estar no WA** — funciona só pra contatos com conversa existente (ou a função Store.Cmd.call falha no lado WA)
- **Pode quebrar se Meta atualizar WA Web** — Store.Cmd.call é API interna não documentada
- **Só funciona com whatsapp-web.js engine no OpenWA** — engine Baileys retorna 501

## Próximos passos

- [ ] Webhook OpenWA → extensão: detectar fim da chamada via `call.received/accepted/rejected/missed`
- [ ] Sincronização automática com Pipedrive
- [ ] Log da chamada como nota no Pipedrive
- [ ] Auto-criar conversa via campo de busca do WA Web

## Licença

MIT — fork do OpenWA sob AGPL, extensão sob MIT.