# Podman / OCI image for findings-explorer. No npm install step: the app has no dependencies.
FROM docker.io/library/node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    FINDINGS_PATH=/app/data/findings.json

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY data ./data

# The official node image ships an unprivileged "node" user.
USER node
EXPOSE 8080

# Note: Podman only stores HEALTHCHECK when building with --format docker
# (compose.yaml repeats the check, so it works either way).
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
