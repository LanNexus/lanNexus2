FROM oven/bun:1.3.10-debian AS dependencies

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.3.10-debian AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    PORT=4000 \
    REPO_DB_PATH=/storage/data/repo.db \
    REPO_ZIPS_DIR=/storage/zips \
    REPO_SERVER_ZIPS_DIR=/storage/server-zips \
    REPO_IMAGES_DIR=/storage/images \
    REPO_TMP_DIR=/storage/tmp \
    TMPDIR=/storage/tmp

COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json bun.lock tsconfig.json ./
COPY src ./src

# Docker initializes an empty named volume with these ownerships and modes.
RUN mkdir -p /storage/data /storage/zips /storage/server-zips /storage/images /storage/tmp \
    && chown -R bun:bun /storage \
    && chmod 0700 /storage /storage/data /storage/zips /storage/server-zips /storage/images /storage/tmp

USER bun
EXPOSE 4000/tcp
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["bun", "-e", "try { const response = await fetch('http://127.0.0.1:4000/health', { signal: AbortSignal.timeout(3000) }); process.exit(response.status === 200 ? 0 : 1); } catch { process.exit(1); }"]
CMD ["bun", "run", "src/server.ts"]
