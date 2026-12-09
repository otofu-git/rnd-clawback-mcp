# 연구비 환수 위험 찾기 — MCP 서버(Streamable HTTP, :8000)
# 12/9 취약점 검사: node:24-slim(Debian)의 zlib1g CVE-2023-45853(Critical) → Alpine으로 바꾸고,
# 실행 이미지에서는 npm·corepack·yarn을 지운다(npm에 묶인 tar의 High 22건). 서버는 node만 있으면 돈다.

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-alpine
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn* \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY data ./data
ENV NODE_ENV=production
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8000/health >/dev/null || exit 1
USER node
CMD ["node", "src/node-server.ts"]
