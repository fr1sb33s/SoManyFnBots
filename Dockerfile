# syntax=docker/dockerfile:1

# So Many Fn Bots — self-contained image with the .NET 10 runtime and Node.js 22.
#
#   docker build -t so-many-fn-bots .
#   docker run --rm -p 127.0.0.1:8787:8787 \
#     -e SMFB_DYNAMODB_ENDPOINT=http://host.docker.internal:8000 \
#     -e SMFB_DYNAMODB_TABLE=so-many-fn-bots \
#     -v "$PWD/data:/app/data" so-many-fn-bots
#
# The API listens on 0.0.0.0 *inside* the container (required for port
# publishing); publish it to 127.0.0.1 only so it stays local to your machine.

# ---------------------------------------------------------------------------
# 1. Build the C# replay decoder with the .NET 10 SDK
# ---------------------------------------------------------------------------
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS parser-build

WORKDIR /src/parser

# Restore first so NuGet packages are cached unless the project changes.
COPY parser/ReplayDecoder.csproj ./
RUN dotnet restore ReplayDecoder.csproj

COPY parser/Program.cs ./
RUN dotnet publish ReplayDecoder.csproj -c Release --no-restore -o /out/parser

# ---------------------------------------------------------------------------
# 2. Build the Node server and the React web app (Node 22)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS node-build

WORKDIR /src

# Install workspace dependencies against the lockfile.
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci

COPY server server
COPY web web
RUN npm run build -w server && npm run build -w web

# ---------------------------------------------------------------------------
# 3. Production-only Node dependencies for the runtime image
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS node-deps

WORKDIR /src
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci --omit=dev && mkdir -p server/node_modules

# ---------------------------------------------------------------------------
# 4. Runtime image: Node.js 22 + .NET 10 runtime
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

# The framework-dependent decoder only needs the .NET runtime (not the SDK).
# Node.js is already on the base image; curl is only used to fetch the runtime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl libicu72 libssl3 \
 && curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh \
 && bash /tmp/dotnet-install.sh \
      --channel 10.0 \
      --runtime dotnet \
      --install-dir /usr/share/dotnet \
      --no-path \
 && ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet \
 && rm -f /tmp/dotnet-install.sh \
 && rm -rf /var/lib/apt/lists/* \
 && dotnet --list-runtimes

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    SMFB_DATA_DIR=/app/data \
    SMFB_DYNAMODB_TABLE=so-many-fn-bots \
    DOTNET_ROOT=/usr/share/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1

WORKDIR /app

# Runtime pieces only: compiled server, built web app, published decoder, deps.
COPY --from=node-deps --chown=node:node /src/node_modules ./node_modules
# better-sqlite3 (used for the one-time legacy SQLite import) may be nested
# under the server workspace rather than hoisted.
COPY --from=node-deps --chown=node:node /src/server/node_modules ./server/node_modules
COPY --from=node-build --chown=node:node /src/server/dist ./server/dist
COPY --from=node-build --chown=node:node /src/web/dist ./web/dist
COPY --from=parser-build --chown=node:node /out/parser ./parser/bin/Release/net10.0
COPY --chown=node:node server/package.json ./server/package.json
COPY --chown=node:node versions.txt ./versions.txt

# Temporary uploads and any pre-DynamoDB SQLite library (imported once) live
# here. The match library itself is in DynamoDB (DynamoDB Local in compose.yaml
# or real AWS DynamoDB when SMFB_DYNAMODB_ENDPOINT is unset). Bind-mount host
# ./data on /app/data to keep uploads/backups across container rebuilds.
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/dist/index.js"]
