FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production \
    TZ=Asia/Manila \
    DB_PATH=/data/attendance.db

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

# Mount a persistent volume here so time records survive redeploys.
VOLUME /data

# Register slash commands, then start the bot.
CMD ["sh", "-c", "node src/deploy-commands.js && node src/index.js"]
