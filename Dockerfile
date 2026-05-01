FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY --from=builder /app/node_modules ./node_modules
COPY server.js host.html player.html package.json ./
RUN chown -R app:app /app
USER app
EXPOSE 3456
ENV PORT=3456
ENV HOST=0.0.0.0
ENV NODE_ENV=production
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://localhost:3456/health || exit 1
CMD ["node", "server.js"]
