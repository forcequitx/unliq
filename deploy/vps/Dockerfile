# One image for the api and keeper services in docker-compose.yml: the repository with its packages installed and the app
# built. Next.js builds the NEXT_PUBLIC_ settings into the app, so they are build arguments; they are public values.
FROM node:22-bookworm-slim
WORKDIR /unliq

# The package manifests alone, so the install layer is rebuilt only when a dependency changes.
COPY package.json package-lock.json ./
COPY packages/client/package.json packages/client/
COPY keeper/package.json keeper/
COPY deployer/package.json deployer/
COPY alerts/package.json alerts/
COPY app/package.json app/
RUN npm ci

COPY . .

ARG NEXT_PUBLIC_SOLANA_RPC_URL
ARG NEXT_PUBLIC_UNLIQ_PROGRAM_ID
ARG NEXT_PUBLIC_UNLIQ_LOOKUP_TABLE
ARG NEXT_PUBLIC_TELEGRAM_BOT
# The services run as the unprivileged `node` user, which owns only what the app writes while running.
RUN npm run build --workspace app && chown -R node:node app/.next
USER node
