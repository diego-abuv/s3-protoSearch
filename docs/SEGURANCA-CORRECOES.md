# Correções de segurança — branch `seguranca/correcoes`

Branch criada a partir da `main` (`f0124f6`, 29/09/2026). Este arquivo registra, de forma
detalhada, o que foi feito em cada etapa, para revisão manual antes do merge.
O resumo comparativo entre o plano do Claude e a minha análise está em
[`REVISAO-SEGURANCA.md`](REVISAO-SEGURANCA.md).

> Não há build nem type-check neste projeto (JavaScript, sem TypeScript).
> Os comandos de verificação são `npm test` e `npm run lint`.

## Etapa 1 — Imediato (concluída em 10/12/2026)

### 1.1 Dependências — commit `ecaa557`

- `body-parser` 2.3.0 → **2.4.0** (CVE-2026-111181, DoS sem login, via `express.json()`).
- `proxy-addr` 2.0.7 → **2.0.8**, `qs` 6.15.3 → **6.17.1**, `ip-address` 10.7.0 → **10.7.7**.
- `vitest` 4.1.10 → **4.1.12**, `vite` 8.1.4 → **8.4.2**.
- `@smithy/node-http-handler` declarado no `package.json` (`^4.14.2`, versão mais
  recente da faixa `^4.8.2` sugerida). Ele já era importado em
  `src/routes/download.js` e `src/services/s3SearchService.js`, mas não estava
  declarado — vinha "de carona" com o SDK da AWS.
- As versões transitivas foram fixadas com um bloco `"overrides"` no `package.json`
  (`body-parser`, `proxy-addr`, `qs`, `ip-address`, `vite`), porque o `npm audit`
  está bloqueado neste ambiente (o registry devolve `403 policy_denied` no
  endpoint de audit) e o `npm audit fix` não pôde ser usado. As versões resultantes
  no `package-lock.json` foram conferidas uma a uma e batem com as da simulação
  do plano do Claude.
- Detalhe: o `npm install -D vitest@4.1.12` falhou duas vezes com erro interno do
  npm (`Cannot read properties of null (reading 'edgesOut')`, arborist). Funcionou
  com `--legacy-peer-deps`. Isso é um problema do npm 10.9.4 neste ambiente, não
  do projeto — vale testar o `npm ci` no WSL antes do deploy.

### 1.2 `.env` fora da imagem — commit `13b6253`

- `.dockerignore` passou a excluir: `.env`, `.env.*`, `*.md`, `test`, `assets`.
- Antes, o `Dockerfile` fazia `COPY . .` e o `.env` ia gravado na imagem, com
  AWS keys, `JWT_SECRET`, `API_KEY` e `ADMIN_KEY`.

### 1.3 Só dependências de produção — commit `13b6253`

- `Dockerfile`: `RUN npm install` → `RUN npm ci --omit=dev`.
- Verificado fora do Docker: numa cópia temporária, o `npm ci --omit=dev`
  instalou `express`, `@aws-sdk/*` e `jsonwebtoken`, e **não** instalou
  `vitest`/`eslint`. O build Docker em si não foi verificado aqui (não há
  Docker nesta VM) — ver "Passos manuais" abaixo.

### N1 — `NODE_ENV=production` — commit `13b6253`

- `.env.example`, `README.md` e o `environment:` do `docker-compose.yml` passam
  a usar `NODE_ENV=production`. Antes era `busca-ligacoes`, e com qualquer valor
  diferente de `production` o Express inclui stack trace (com caminhos internos)
  nas respostas de erro.
- O valor foi fixado também no `docker-compose.yml` para valer mesmo que o `.env`
  de produção ainda tenha o valor antigo. Atenção: o README descrevia o
  `NODE_ENV` como "identificador do ambiente exibido em logs" — o texto foi
  atualizado, porque a função de segurança dele é mais importante que o rótulo.

### N2 — Placeholders no `.env.example` — commit `13b6253`

- `JWT_SECRET`, `API_KEY` e `ADMIN_KEY` no `.env.example` e no exemplo de `.env`
  do `README.md` foram trocados por placeholders óbvios (`TROQUE-POR-...`).
  Os valores antigos não são reproduzidos neste arquivo.
- **Não foi feita rotação de segredos aqui.** Se o `.env` de produção usa os
  mesmos valores que estavam no exemplo, eles devem ser considerados expostos
  (o repositório é público) e rotacionados — ver "Passos manuais".

### 1.4 Rebuild com imagens base atualizadas — passo manual

- Não é mudança de código. Fazer no deploy (ver "Passos manuais").

### 1.5 Trocar as chaves, se a imagem circulou — passo manual

- Ver "Passos manuais". Nenhuma chave foi trocada nesta etapa.

## Verificação da Etapa 1

- `AWS_BUCKET_NAME=bc-audios npm test`: **326 passed, 0 failed** (15 arquivos).
- `npm run lint`: **ok**, sem erros.
- Observação sobre os testes: sem a variável `AWS_BUCKET_NAME`, 2 testes de
  `test/services/s3SearchService.test.js` falham porque esperam o bucket
  `bc-audios` (`src/services/s3SearchService.js` lê `process.env.AWS_BUCKET_NAME
  || ''`). Isso já acontecia antes das minhas mudanças — é dependência de
  ambiente, não regressão. Com a variável setada, passam todos.
- Não há script de build nem de type-check no `package.json` (só `test`, `lint`,
  `start`, `dev`, `format`).

## Passos manuais (para o Diego, antes/depois do deploy)

- [ ] Backup: `sudo cp /db/app.db /db/app.db.bak-$(date +%F)`.
- [ ] Se o `.env` de produção usa os valores antigos do exemplo para
      `JWT_SECRET`, `API_KEY` ou `ADMIN_KEY`, rotacionar cada um (e atualizar o
      n8n, no caso da `API_KEY`). Se a imagem Docker antiga circulou (registry,
      backup, `docker save`), rotacionar também a AWS Access Key.
- [ ] Atualizar o `.env` de produção: `NODE_ENV=production` (o compose já força
      esse valor, mas deixe o `.env` consistente).
- [ ] Rebuild com imagens atualizadas (depois do release de segurança do Node
      de 09/12/2026, ou repetir depois):
      `docker compose -f docker-compose.yml -f docker-compose.https.yml pull caddy redis`
      e `docker compose -f docker-compose.yml -f docker-compose.https.yml build --pull --no-cache s3-protosearch`,
      depois `up -d`. **Não usar `down -v`** (apaga o volume `caddy_data`).
- [ ] Conferir no container: `ls /app/.env` deve dizer que o arquivo não existe;
      `node -v` (mínimo 22.23.5 ou a versão de 09/12), `caddy version` (mínimo
      2.11.9), `redis-server --version` (mínimo 7.4.11).
- [ ] Testar na mão: login, busca no S3, busca local, os dois tipos de download,
      painel admin e exportação do CSV.
- [ ] Opcional: `trivy image <nome-da-imagem>`.

## Próximas etapas (ainda não implementadas)

- **Etapa 2:** `pipeline` no download do S3, auditoria de downloads, escrita
  atômica do banco (`sqlite.js`).
- **Etapa 3:** restringir keys do `/download-s3`, validar `pasta` e termo de
  busca, neutralizar fórmulas no CSV, escapar aspas no `escapeHtml`, fechar o
  `/register` depois do primeiro usuário, validar `role` e revogar sessões no
  PATCH. Decisões pendentes: tamanho mínimo do termo de busca e confirmar se
  alguma automação usa o `/register`.
- **Etapa 4:** descontinuar o modo HTTP, rodar o container sem root, restringir
  o `/api-docs`, melhorar a `API_KEY` (expiração/revogação/rate limit).
