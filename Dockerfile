FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY src src
COPY public public
RUN mkdir /data && chown node /data
USER node
ENV DB_PATH=/data/casino.db PORT=3000
EXPOSE 3000
CMD ["node", "src/server.js"]
