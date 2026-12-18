# Build on a PC or CI. The NAS only needs the final image.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS web
WORKDIR /build
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.js ./
COPY src ./src
RUN npm run build -- --mode nas

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
RUN apk add --no-cache ffmpeg vips-tools vips-heif libheif-libde265 \
    tesseract-ocr
# Official tessdata_fast 4.1.0, Apache-2.0. No downloads on the NAS.
ADD --chmod=0444 --checksum=sha256:a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730 \
    https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/65727574dfcd264acbb0c3e07860e4e9e9b22185/chi_sim.traineddata /usr/share/tessdata/chi_sim.traineddata
ADD --chmod=0444 --checksum=sha256:7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2 \
    https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/65727574dfcd264acbb0c3e07860e4e9e9b22185/eng.traineddata /usr/share/tessdata/eng.traineddata
ADD --chmod=0444 --checksum=sha256:cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30 \
    https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/65727574dfcd264acbb0c3e07860e4e9e9b22185/LICENSE /usr/share/tessdata/LICENSE
WORKDIR /app
COPY --from=web /build/dist ./dist
COPY server/ ./server/
RUN chmod -R a=rX /app && mkdir /data && chown node:node /data
ENV NODE_ENV=production ONEPIC_BUNDLED_OCR=1 ONEPIC_DATA=/data SQLITE_TMPDIR=/data ONEPIC_PASSWORD_FILE=/run/secrets/onepic
USER node
EXPOSE 4173
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:4173/healthz || exit 1
CMD ["node","--max-old-space-size=128","server/main.mjs","--nas"]
