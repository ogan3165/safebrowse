FROM node:24-slim

RUN apt-get update && apt-get install -y chromium --no-install-recommends && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .

ENV CHROME_PATH=/usr/bin/chromium
ENV PORT=10000
EXPOSE 10000
CMD ["node", "server.js"]
