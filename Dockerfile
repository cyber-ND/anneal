# The project has no dependencies, so there is nothing to install and no build
# step at deploy time: ui/index.html is committed, already built.
FROM node:22-alpine

WORKDIR /app
COPY . .

ENV PORT=8080
EXPOSE 8080

# Run as the image's non-root user.
USER node

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

CMD ["node", "server.mjs"]
