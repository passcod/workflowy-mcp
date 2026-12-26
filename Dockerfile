FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.js ./
# Reported at /health so people can see which commit is running.
ARG COMMIT=unknown
ENV COMMIT=$COMMIT
USER node
CMD ["node", "server.js"]
