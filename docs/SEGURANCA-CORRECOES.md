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

## Etapa 2 — Estabilidade e rastreabilidade (concluída em 10/12/2026)

Commit `9d3baf2`. Testes: 330 passed, lint ok.

- **2.1:** download do S3 usa `stream.pipeline` em vez de `Body.pipe`.
- **2.2:** downloads (S3 e local) registram auditoria (`action: download`,
  `origem=s3/local`); tentativas negadas registram `download_denied`. O painel
  admin ganhou rótulos e filtro para `download`, `download_denied` e `register`.
- **2.3:** `sqlite.js` `save()` grava em `app.db.tmp` e renomeia (atômico).
  Retenção de 90 dias da auditoria mantida como está — confirmar com o
  Jurídico se 90 dias são suficientes.

## Etapa 3 — Validações e controle de acesso (concluída em 10/12/2026)

Commit `a3251b7`. Testes: 358 passed, lint ok.

- **3.1:** `/download-s3` só aceita keys `<raiz>/AAAA/M/D/arquivo`, com a raiz
  em `AWS_PREFIX_ROOTS` (função exportada `isValidS3Key`, com testes).
- **3.2:** `pasta` validada (formato `AAAA-M-D` e data real, ex.: 30/02 é
  inválido); valor não-string dá 400 em vez de 500.
- **3.3:** termo de busca mínimo de **3 caracteres** por padrão, configurável
  por `MIN_SEARCH_TERM_LENGTH`. O plano sugeria 6, mas protocolos curtos e os
  testes existentes usam 5 dígitos — 3 bloqueia a extração com 1–2 caracteres
  sem quebrar buscas legítimas. Suba para 6 se os protocolos permitirem.
- **3.4:** CSV neutraliza campos que começam com `= + - @` (apóstrofo inicial).
- **3.5:** `escapeHtml` escapa `"` e `'` (além de `<`, `>` e `&`).
- **3.6:** `/register` só funciona com a tabela de usuários vazia (primeiro
  admin) e passa a ser auditado (`action: register`). README e Swagger
  atualizados. **Confirmar que nenhuma automação usa essa rota.**
- **3.7:** `role` validada (`admin`/`user`) em register, `POST` e `PATCH`
  `/admin/users`; o PATCH revoga os refresh tokens ao trocar senha ou perfil.
- **N3:** `data-role="${u.role}"` sem escape no painel — resolvido pela
  validação de `role` + `escapeHtml` com aspas.
- **N4:** `/download-local` resolve symlinks com `fs.realpathSync` e compara
  o caminho real com as bases reais.
- **N5:** rate limit de 30/min nos downloads.
- **N6:** `/refresh` com rate limit (10/min) e checagem de `blocked`.
- **N7:** `Content-Disposition` sanitizado (`filename` sem aspas/quebras de
  linha + `filename*=UTF-8''`).
- **N8:** admin não pode rebaixar o próprio perfil, nem excluir/bloquear a
  si mesmo.
- **N9:** `PATCH` com username duplicado dá 409 (antes era 500 por UNIQUE
  constraint).
- **N12:** CSP com `object-src 'none'`, `base-uri 'self'` e
  `frame-ancestors 'self'`.
- **4.4 (antecipado):** `/api-docs` desabilitado em produção
  (`NODE_ENV=production`).
- **4.5 (parcial):** API key comparada com `timingSafeEqual` sobre o hash
  SHA-256 e com rate limit (60/min). A chave continua única e sem expiração —
  expiração/revogação da API key ficou para a refatoração futura.

## Etapa 4 — Endurecimento e HTTPS (concluída em 10/12/2026)

Commit `8dd2aee`. Testes: 358 passed, lint ok.

- **4.1:** `docker-compose.http.yml` removido; `.env.example` e README só
  documentam HTTPS. Desenvolvimento local sem Docker continua podendo usar HTTP.
- **4.2:** corrigida a orientação de domínio no README (o placeholder citado
  não existia no `Caddyfile`) e documentada a distribuição do `root.crt`
  interno (só o certificado, nunca a chave).
- **4.3:** `Dockerfile` com `USER node` (+ `chown` de `/app`) e `HEALTHCHECK`.
  **Antes do deploy: `sudo chown -R 1000:1000 /db` e testar a leitura dos
  shares em `/sharepoint` como usuário node** — as permissões da montagem
  CIFS podem impedir o acesso.
- **4.5:** o servidor avisa em log se `JWT_SECRET` < 32 ou `API_KEY`/
  `ADMIN_KEY` < 16 caracteres. **Decisão deliberada:** o aviso não impede a
  subida, porque os valores reais de produção são desconhecidos aqui e travar
  a subida seria um lockout. Gere valores longos com
  `openssl rand -hex 32` e rotacione (ver passos manuais).
- **N10 (Redis):** suporte a senha já existe via `REDIS_URL` (ex.:
  `redis://:SENHA@redis:6379`); o `.env.example` documenta como ativar o
  `requirepass`. Não foi ativado por padrão para não quebrar o deploy atual.
- **N11 (parcial):** hardening aplicado (read_only, tmpfs `/tmp`, `cap_drop:
  ALL` + `NET_BIND_SERVICE`, `no-new-privileges`, HEALTHCHECK). **Pin de
  versões/digests das imagens não aplicado** — as tags exatas citadas no plano
  podem não existir no registry; o pin fica para a rotina mensal de
  manutenção, junto com o rebuild com `--pull`.

## Revisão do Sonnet (11/12/2026) — correções aplicadas

Antes do teste local, o Sonnet revisou a branch e apontou um bloqueador e
ajustes. Todos os itens foram conferidos no código e corrigidos:

1. **Bloqueador:** o rate limit de downloads era `router.use(...)` e valia
   para tudo que passava pelo router, incluindo o painel admin (montado
   depois em `app.js`) — 40 chamadas a `/admin/...` davam 10 respostas 429.
   Agora o limitador é aplicado só nas duas rotas de download, com teste
   usando o rate-limit real provando que `/admin/stats` não é limitado e
   `/download-s3` é.
2. O PATCH revogava as sessões sempre que `role` vinha preenchido, e o painel
   sempre envia `role` — editar o nome deslogava o usuário. Agora só revoga
   se a senha trocou ou o perfil realmente mudou.
3. `isValidS3Key` exigia exatamente `raiz/AAAA/M/D/arquivo`; agora aceita
   subpastas dentro do dia (a busca lista por prefixo e traz esses arquivos).
4. `fs.realpathSync` virou `fs.promises.realpath` com timeout de 5s (mesmo
   padrão de `localSearchService`) — share CIFS travado não bloqueia mais o
   servidor; timeout dá 503.
5. O mínimo do termo de busca agora valida o termo efetivo
   (`path.parse(termo).name`): `a.ab` não passa mais.
6. HEALTHCHECK usa `127.0.0.1` em vez de `localhost` (que no Alpine pode
   resolver para `::1`).
7. Removido o bloco `overrides` do `package.json` (versões exatas congelavam
   as dependências); o lockfile manteve as versões corrigidas e os testes
   passaram sem ele. `cross-spawn`, `brace-expansion` e `minimatch` (dev)
   atualizados via `npm update`.

Menores também corrigidos: o limite da API key só conta tentativas que
falham (`skipSuccessfulRequests`), o volume legítimo do n8n não consome o
limite; `escapeHtml` removido de três pontos que usam `textContent`
(mostravam `&#39;` na tela); erro do S3 agora registra `download_error`
(separado de `download_denied`, com rótulo e filtro no painel);
`Content-Disposition` com fallback ASCII no `filename=` e nome UTF-8 no
`filename*=`, e `Content-Type` saneado (caractere fora de Latin-1 não faz
mais o `setHeader` lançar com o stream aberto).

Pendente de decisão: os dois arquivos em `docs/` citam falhas que estavam
abertas e o repositório é público. Depois do merge elas viram histórico de
correções já aplicadas, mas enquanto a branch não é mergeada o roteiro está
exposto. Decidir se ficam no repositório ou saem antes do merge.

## Verificação final (Etapas 2–4)

- `AWS_BUCKET_NAME=bc-audios npm test`: **358 passed, 0 failed** (16 arquivos);
  depois da revisão do Sonnet, **364 passed** (17 arquivos).
- `npm run lint`: **ok**, sem erros.
- Sem build nem type-check no projeto (JavaScript, sem TypeScript).
- Não verificado aqui: build Docker, leitura dos shares como usuário node,
  deploy com Caddy/HTTPS e comportamento com o `.env` real de produção.

## Passos manuais (atualizado — para o Diego, antes/depois do deploy)

- [ ] Backup: `sudo cp /db/app.db /db/app.db.bak-$(date +%F)`.
- [ ] `sudo chown -R 1000:1000 /db` (o container agora roda como usuário node).
- [ ] Se o `.env` de produção usa os valores antigos do exemplo para
      `JWT_SECRET`, `API_KEY` ou `ADMIN_KEY`, rotacionar cada um (e atualizar o
      n8n, no caso da `API_KEY`). Se a imagem Docker antiga circulou, rotacionar
      também a AWS Access Key.
- [ ] Atualizar o `.env` de produção: `NODE_ENV=production`,
      `PUBLIC_PROTOCOL=https`, `PORT=80`. Confirmar que nenhuma automação usa o
      `/register` (agora fechado após o primeiro usuário) nem o modo HTTP.
- [ ] Rebuild: `docker compose -f docker-compose.yml -f docker-compose.https.yml build --pull --no-cache s3-protosearch` e `up -d`. **Não usar `down -v`** (apaga o volume `caddy_data`).
- [ ] Conferir no container: `ls /app/.env` não existe; `node -v`, `caddy version`, `redis-server --version`; `docker ps` mostra o app `healthy`.
- [ ] Testar a leitura dos shares em `/sharepoint` e o fluxo completo: login, busca no S3, busca local, os dois downloads, painel admin, exportação do CSV e criação de usuário pelo painel.
- [ ] Distribuir o `root.crt` do Caddy às máquinas dos usuários, se ainda não foi feito.
- [ ] Confirmar com o Jurídico se 90 dias de retenção da auditoria são suficientes.
- [ ] Opcional: ativar senha no Redis (`REDIS_PASSWORD` + `requirepass` + `REDIS_URL` com senha) e `trivy image <nome-da-imagem>`.
