# Remote mode in a container: the gateway as a custom connector for Claude Duet and claude.ai.
# Encrypted state (sign-ins and each user's upstream logins) lives in /data. Mount a volume there.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    GATEWAY_HOME=/data \
    GATEWAY_LISTEN_HOST=0.0.0.0 \
    PORT=33420
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# Run as the unprivileged "node" user; /data is theirs so a fresh volume is writable.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 33420
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Needs GATEWAY_PUBLIC_URL. Optional: GATEWAY_OWNER_PASSWORD and GATEWAY_SECRET (else the first-run
# setup on /accounts and a key in /data), and a starting config (GATEWAY_CONFIG or GATEWAY_CONFIG_YAML).
CMD ["node", "dist/index.js", "serve", "--remote"]
