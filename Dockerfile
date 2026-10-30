FROM oven/bun:1 AS base
WORKDIR /app

# Copy dependency files first (for better layer caching)
COPY package.json bun.lock bunfig.toml ./

# Install dependencies into a volume that survives the host bind mount
RUN bun install --frozen-lockfile

# Copy the rest of the source
COPY . .

# The dev command is overridden in docker-compose via the `command` field
CMD ["bun", "--hot", "run", "src/server.ts"]
