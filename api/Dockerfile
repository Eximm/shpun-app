# ---------- build stage ----------
FROM node:22-alpine AS build
WORKDIR /app

# Явно копируем package.json и package-lock.json
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# ---------- runtime stage ----------
FROM node:22-alpine
WORKDIR /app

ARG EASY_APK_WORKER=false
RUN apk add --no-cache openssh-client && if [ "$EASY_APK_WORKER" = "true" ]; then apk add --no-cache python3 py3-cryptography; fi

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# В рантайме ставим только prod зависимости строго по lockfile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Забираем только dist
COPY --from=build /app/dist ./dist

CMD ["node","dist/index.js"]
