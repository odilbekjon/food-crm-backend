# Muqobil joylashtirish usuli (Render'da "Docker" runtime, Fly.io, VPS). Render'ning oddiy Node runtime'i uchun kerak emas.
# Eslatma: bu fayl shu muhitda sinalmagan (Docker o'rnatilmagan edi).
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
COPY drizzle ./drizzle
RUN npm run build && npm prune --omit=dev --omit=optional

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY package.json ./
EXPOSE 3000
USER node
CMD ["node", "dist/index.js"]
