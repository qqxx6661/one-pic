# Build on a PC or CI. The NAS only needs the final image.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS web
WORKDIR /build
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.js ./
COPY src ./src
RUN npm run build -- --mode nas

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
RUN apk add --no-cache ffmpeg vips-tools vips-heif libheif-libde265
WORKDIR /app
COPY --from=web /build/dist ./dist
COPY server/ ./server/
RUN chmod -R a=rX /app && mkdir /data && chown node:node /data
ENV NODE_ENV=production ONEPIC_DATA=/data SQLITE_TMPDIR=/data ONEPIC_PASSWORD_FILE=/run/secrets/onepic
USER node
EXPOSE 4173
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:4173/healthz || exit 1
CMD ["node","--max-old-space-size=128","server/main.mjs","--nas"]
