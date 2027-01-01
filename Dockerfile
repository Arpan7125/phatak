FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server server
COPY web web
RUN mkdir /data && chown node /data
USER node
ENV NODE_ENV=production PHATAK_DB=/data/phatak.db HOST=0.0.0.0
EXPOSE 3000
CMD ["node", "server/index.js"]
