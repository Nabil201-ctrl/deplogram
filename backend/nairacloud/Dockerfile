FROM node:20-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --ignore-scripts

FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG APP=api
RUN npx nest build ${APP}

FROM node:20-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/apps/node-agent/bin/node-agent /usr/local/bin/nairacloud-node-agent
# Falco installer bundle consumed by node onboarding (resolveFalcoBundleDir).
# Without this the runner stage ships no bundle and every onboard skips Falco.
COPY --from=build /app/apps/node-agent/internal/runtime/falco ./apps/node-agent/internal/runtime/falco
# Incus + host-hardening bundle for secure controlled nodes (runtime=incus).
COPY --from=build /app/apps/node-agent/internal/runtime/incus ./apps/node-agent/internal/runtime/incus
COPY package.json ./
# Legal documents served by LegalService (default LEGAL_DOCS_PATH is ./legal-docs).
COPY --from=build /app/legal-docs ./legal-docs
ARG APP=api
ENV APP=${APP}
EXPOSE 3000 3002
CMD ["sh", "-c", "node dist/apps/${APP}/main.js"]
