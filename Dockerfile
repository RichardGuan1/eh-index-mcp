FROM node:24-bookworm-slim AS build

WORKDIR /app
COPY compat ./compat
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

RUN npm run build

FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
COPY compat ./compat
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --workspaces=false && npm cache clean --force

COPY --from=build /app/dist ./dist

USER node

ENTRYPOINT ["node", "dist/index.js"]
