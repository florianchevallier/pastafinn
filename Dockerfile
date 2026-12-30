FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.29-alpine
# The base image replaces the environment variables of this template at startup.
COPY nginx.conf /etc/nginx/templates/default.conf.template
# Optional: the Jellyfin server to sign in to, instead of asking for its address.
ENV JELLYFIN_URL=""
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
