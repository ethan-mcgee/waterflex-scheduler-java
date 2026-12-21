FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
# The day this image last took its distribution's fixes. Change it to rebuild with the current ones (docs/operations-runbook.md,
# "Containers and images").
ARG PATCHED=2026-12-21
# Prisma's engine detection needs openssl on the PATH, both when npm ci downloads the schema engine and when it runs.
RUN apk upgrade --no-cache && apk add --no-cache bash openssl
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx prisma generate
RUN npm run build

FROM base
# npm carries its own copies of packages with known vulnerabilities, and a running portal never installs anything. These
# two stand in for it, so every command keeps working: npm run <script>, npm start and npx <installed tool>.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --chmod=755 docker/npm docker/npx /usr/local/bin/
COPY --from=build /app /app
EXPOSE 3000
CMD ["npm", "run", "start"]
