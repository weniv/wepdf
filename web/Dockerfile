# wepdf 웹 버전 (저장소 맨 위에서: docker build -f web/Dockerfile -t wepdf-web .)
# 화면을 빌드하는 단계와 서버만 도는 단계로 나눈다. PDF를 열고 만드는 일은 브라우저가 하고(web/client/doc/engine),
# 서버는 정적 파일(화면·글꼴·wasm)만 내준다. 그래서 서버 단계에는 node_modules가 없다.

FROM node:22-bookworm-slim AS build
WORKDIR /app
# 데스크톱용 Electron 실행 파일은 내려받지 않는다 (화면 빌드에는 쓰지 않는다)
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY scripts ./scripts
COPY desktop ./desktop
COPY web ./web
RUN npm run web:build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package.json LICENSE THIRD-PARTY-NOTICES.txt ./
COPY desktop/fonts ./desktop/fonts
COPY web/server ./web/server
COPY --from=build /app/dist-web ./dist-web
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "web/server/server.mjs"]
