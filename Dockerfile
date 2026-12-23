FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=3000 DB_PATH=/data/tomato.db
RUN mkdir /data
EXPOSE 3000
CMD ["node","src/server.js"]
