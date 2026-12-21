FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -r /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server ./server
COPY skills ./skills
COPY web ./web
COPY editor ./editor
RUN npm run build:editor && install -d -m 0700 -o node -g node /var/lib/vibe
USER node
ENV VIBE_HOME=/var/lib/vibe VIBE_BIND=0.0.0.0 VIBE_PORT=4671
EXPOSE 4671
CMD ["node", "server/main.ts"]
