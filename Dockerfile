FROM oven/bun:1-alpine
WORKDIR /app
COPY src ./src
COPY public ./public
ENV PORT=8080
EXPOSE 8080
USER bun
CMD ["bun", "src/server.ts"]
