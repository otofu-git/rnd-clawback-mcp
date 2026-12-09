# 연구비 환수 위험 찾기 — MCP 서버(Streamable HTTP, :8000)
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY data ./data
ENV NODE_ENV=production
EXPOSE 8000
USER node
CMD ["node", "src/node-server.ts"]
