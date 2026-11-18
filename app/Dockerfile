FROM node:22-alpine
WORKDIR /app
COPY server.js setup.js ./
COPY public ./public
# roda como usuário sem privilégios (nunca como root)
RUN mkdir -p /app/dados && chown node:node /app/dados
USER node
ENV NODE_ENV=production HOST_APP=0.0.0.0 PASTA_DADOS=/app/dados
EXPOSE 3000 3001
CMD ["node", "server.js"]
