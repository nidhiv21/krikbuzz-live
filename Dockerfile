FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY shared shared
COPY web web
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/web/dist web/dist
COPY package.json ./
COPY server server
COPY shared shared
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
