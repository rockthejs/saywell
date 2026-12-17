FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ENV NODE_ENV=production
# Accounts live in /app/data. Mount a persistent volume there (a Railway volume,
# or `docker run -v saywell-data:/app/data`) so they survive deploys.
RUN mkdir -p /app/data && chown -R node:node /app/data
EXPOSE 8787
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
