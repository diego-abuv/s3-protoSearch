# Usa uma versão estável e leve do Node
FROM node:22-alpine

# Define o diretório de trabalho
WORKDIR /app

# Copia apenas os arquivos de dependências para otimizar o cache
COPY package*.json ./

# Instala apenas dependências de produção
RUN npm ci --omit=dev

# Copia o restante do código fonte
COPY . .

# 4.3: roda sem root. O /db (volume) precisa pertencer ao uid 1000 no host
# (sudo chown -R 1000:1000 /db); os shares em /sharepoint sao montados
# read-only e precisam permitir leitura para esse usuario.
RUN chown -R node:node /app
USER node

# Expõe a porta
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://localhost:${PORT:-80}/ || exit 1

# Comando para iniciar a aplicação
CMD ["node", "src/server.js"]