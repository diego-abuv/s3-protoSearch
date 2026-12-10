# Revisão de segurança — s3-protoSearch

Data da revisão: 10/12/2026
Base: branch `main` (`f0124f6`, 29/09/2026)
Origem: comparação entre o plano do Claude Code (Sonnet 5.5, effort low, análise de 08/12/2026, arquivo `PLANO-SEGURANCA_0_fjvg.md`) e uma análise independente feita por mim sobre o código atual.

## Contexto

Sistema interno (Jurídico, Fraude, Auditoria), sem exposição à internet. Roda em Docker com Node 22 Alpine, atrás do Caddy com `tls internal`. O risco principal não é ataque externo direto, e sim uso indevido por quem já está na rede ou já tem login — ou um computador infectado na rede interna, que teria que passar por diversas camadas de segurança antes de chegar na aplicação.

Por enquanto o sistema funciona bem e a ideia é só garantir a segurança dele. Uma refatoração futura para NestJS + Next.js, com banco mais robusto (Prisma/PostgreSQL), é uma ideia para depois — não faz parte deste documento.

> Este documento descreve falhas ainda abertas. Avalie quem tem acesso ao repositório antes de versioná-lo.

## Veredito geral

O plano do Claude acertou a maior parte: **17 dos 20 itens confirmados, 3 parciais**. Nenhum item foi considerado falso.

Limites da minha análise: nenhuma falha foi explorada na prática, as imagens Docker não foram escaneadas e o ambiente de produção não foi inspecionado. O `npm audit` não pôde ser reproduzido no meu ambiente (o registry devolveu `403`), então a contagem de "13 alertas" e a simulação do `npm audit fix` do plano não foram confirmadas por mim — as versões do lockfile batem com o "antes" descrito no plano.

## Prioridade revisada

1. **Etapa 1 — imediato:** atualizar o `body-parser` (CVE-2026-111181, DoS sem login), colocar `NODE_ENV=production` (hoje vaza stack trace) e revisar o `.env.example`.
2. **Etapa 1 — imediato:** tirar o `.env` da imagem Docker e instalar só dependências de produção.
3. **Etapa 2 — próximos dias:** tratar erros no download do S3 com `pipeline`, registrar downloads na auditoria e proteger a escrita do banco.
4. **Etapa 3 — próxima entrega:** validações e controle de acesso (itens 3.1 a 3.7 abaixo, com as correções de prioridade).
5. **Etapa 4 — planejado:** endurecimento e HTTPS (descontinuar o modo HTTP, rodar sem root, restringir `/api-docs`, melhorar a `API_KEY`).

## O que o Claude disse e o que eu confirmei

| Item do plano | Veredito | Observação minha |
|---|---|---|
| 1.1 Dependências / CVE-2026-111181 (`body-parser` 2.3.0) | Confirmado | É o item nº 1. Uma requisição gzip malformada derruba o processo, sem login. O alerta "crítico" do `proxy-addr` é falso alarme nesta configuração (`trust proxy = 1` numérico não usa o caminho vulnerável). |
| 1.2 `.env` dentro da imagem | Confirmado | `Dockerfile` faz `COPY . .` e o `.dockerignore` não exclui o `.env`. |
| 1.3 Instalar só dependências de produção | Confirmado | O `Dockerfile` roda `npm install`, sem `--omit=dev` e sem `npm ci`. |
| 1.4 Rebuild com imagens base atualizadas | Confirmado | Tags flutuantes (`node:22-alpine`, `caddy:2-alpine`, `redis:7-alpine`). Versões em produção não conferidas. |
| 1.5 Trocar as chaves, se a imagem circulou | Confirmado | Precaução válida; sem evidência de que a imagem circulou. |
| 2.1 Erros no download do S3 (`Body.pipe`) | Confirmado | `src/routes/download.js:99` usa `pipe` sem tratamento; o `uncaughtException` encerra o processo. Correção ao plano: os testes já usam stream de verdade, não é preciso ajustar mocks. |
| 2.2 Downloads sem auditoria | Confirmado | Login e busca são auditados; download (S3 e local) não é. |
| 2.3 Banco sem escrita atômica | Confirmado | `src/db/sqlite.js` grava o arquivo direto, sem tmp+rename. Retenção de 90 dias confirmada. |
| 3.1 `/download-s3` aceita qualquer key | Confirmado | Nenhuma validação de formato/prefixo da `key`. A IAM na AWS não foi verificável pelo repositório. |
| 3.2 Validar a data (`pasta`) | Parcial — superestimado | A `pasta` realmente não é validada, mas o traversal descrito não escapa da raiz (`parseInt` + `path.join` neutralizam). Manter como higiene, não como urgência. Efeito real hoje: `pasta` não-string quebra fora do `try` e dá 500 sem tratamento. |
| 3.3 Tamanho mínimo no termo de busca | Confirmado | Busca é `includes()`, sem mínimo. |
| 3.4 Fórmulas no CSV de auditoria | Confirmado | Escapa aspas, mas não neutraliza `= + - @` no início do campo. |
| 3.5 `escapeHtml` sem aspas | Confirmado | Não escapa `"` nem `'`, e o resultado vai para atributos (`data-log='...'`). A CSP mitiga execução de scripts, mas a injeção de atributo é real. |
| 3.6 Fechar o `/register` depois do primeiro usuário | Confirmado | Aberto com `ADMIN_KEY`, sem checar tabela vazia, sem audit log, e `role` sem validação. |
| 3.7 Revogar sessões e validar o perfil | Parcial — escopo menor | `PATCH /admin/users/:id` não revoga refresh tokens nem valida `role` — confirmado. Mas block, reset de senha, force-logout e delete **já** revogam. Só falta no PATCH (+ validação de `role` na criação). |
| 4.1 Descontinuar o modo HTTP | Confirmado | Em HTTP, `X-Forwarded-For` forjado burla o rate limit e falsifica o IP da auditoria. Atrás do Caddy (HTTPS) isso não funciona na prática. |
| 4.2 Caddy e certificado interno | Confirmado | `Caddyfile` só atende `localhost` + `tls internal`. Detalhe: o README manda substituir `seu-dominio-aqui.com.br`, mas esse placeholder não existe no `Caddyfile` atual — doc dessincronizada. |
| 4.3 Rodar o container sem root | Confirmado | Sem `USER` no `Dockerfile`. |
| 4.4 Restringir o `/api-docs` | Confirmado | Montado sem autenticação. |
| 4.5 Melhorar a `API_KEY` | Parcial | Comparação simples (`!==`) e sem rate limit — confirmado. Mas o ponto maior é outro: a chave não tem expiração nem revogação (ver achado novo N7). |

## Achados novos (não estavam no plano do Claude)

### Alta

- **N1 — Stack traces vazam em respostas de erro.** O `.env.example` define `NODE_ENV=busca-ligacoes`. Com `NODE_ENV` diferente de `production`, o Express inclui stack trace nas respostas, com caminhos internos. Correção: `NODE_ENV=production` no `.env`/compose. Subir para a Etapa 1.
- **N2 — `.env.example` com valores que parecem segredos reais, em repo público.** `JWT_SECRET` e `API_KEY` não têm cara de placeholder (não contêm "sua/troque/exemplo"). Os valores não são reproduzidos aqui. Se forem os de produção, estão expostos no GitHub público — rotacionar e trocar por placeholders óbvios. Se forem só placeholders estilizados, trocar mesmo assim. Subir para a Etapa 1.

### Média

- **N3 — Injeção de atributo via `role`.** `role` sem validação (register + `POST`/`PATCH /admin/users`) e renderizado sem escape em `data-role="..."` no painel admin. Correção: validar `role ∈ {admin, user}` + escapar aspas no `escapeHtml`.
- **N4 — `/download-local` sem `realpath`.** Usa `path.resolve`, que não resolve symlinks. Um symlink dentro de um share apontando para fora permite baixar qualquer arquivo do container. Correção: `fs.realpath` no caminho resolvido e nas bases antes de comparar. Não há allowlist de extensão — qualquer arquivo sob os shares é baixável por qualquer usuário logado.
- **N5 — Downloads sem rate limit.** `/buscar-arquivo` tem 30/min, mas `/download-s3` e `/download-local` não têm limitador — exfiltração em massa ilimitada.
- **N6 — `/refresh` sem rate limit e sem checar `blocked`.** O token é aleatório e forte, mas não há detecção de abuso.
- **N7 — Injeção no `Content-Disposition` via `nome` em `/download-s3`.** `filename="${nome}"` sem sanitização; `"` permite sair do quoted-string. Correção: sanitizar o nome ou usar `filename*=UTF-8''` com encode.

### Baixa

- **N8 — Admin pode bloquear/excluir/rebaixar a si mesmo.** Risco de lockout. Correção: bloquear auto-operações destrutivas.
- **N9 — `PATCH /admin/users/:id` com username duplicado dá 500 sem tratamento.** O POST checa unicidade antes do `UPDATE`; o PATCH não.
- **N10 — Redis sem senha/TLS.** Sem portas publicadas (só na rede interna do compose), mas um container comprometido lê/escreve o cache. Correção: senha via `requirepass`.
- **N11 — Imagens sem pin e container sem hardening.** Sem versão/digest, sem `read_only`, `cap_drop`, `no-new-privileges` e sem `HEALTHCHECK` no app.
- **N12 — CSP incompleta.** Faltam `object-src 'none'`, `base-uri 'self'` e `frame-ancestors`.

## O que não precisa mudar

- **SQL:** todas as queries usam parâmetros; não há injeção SQL.
- **Refresh token:** hash SHA-256 no banco, rotação a cada uso, revogação no login/logout.
- **Sessões:** login revoga sessões anteriores; block/reset/force-logout/delete revogam os tokens.
- **Senhas/JWT/cookies:** bcrypt, senha mínima de 12 com complexidade, access token de 15 min, cookie `httpOnly` + `sameSite: strict` + `secure` condicional.
- **CORS:** inexistente (same-origin) — correto para este app. Sem SSRF, sem `eval`/desserialização, sem segredos nos logs.
- **`trust proxy = 1` atrás do Caddy:** correto.
