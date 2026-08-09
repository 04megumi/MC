ARG BASE_IMAGE=ubuntu:24.04
FROM ${BASE_IMAGE}

ARG APT_MIRROR=

RUN set -eux; \
    if [ "$APT_MIRROR" = "tencent" ]; then \
      sed -i \
        -e 's|http://archive.ubuntu.com/ubuntu|http://mirrors.cloud.tencent.com/ubuntu|g' \
        -e 's|http://security.ubuntu.com/ubuntu|http://mirrors.cloud.tencent.com/ubuntu|g' \
        -e 's|http://ports.ubuntu.com/ubuntu-ports|http://mirrors.cloud.tencent.com/ubuntu-ports|g' \
        /etc/apt/sources.list.d/ubuntu.sources; \
      apt-get update; \
      apt-get install -y --no-install-recommends ca-certificates; \
      sed -i 's|http://mirrors.cloud.tencent.com|https://mirrors.cloud.tencent.com|g' \
        /etc/apt/sources.list.d/ubuntu.sources; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      openjdk-21-jre-headless \
      nodejs \
      tar \
      unzip; \
    java -version; \
    node --version; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public

ENV NODE_ENV=production \
    DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=8080

VOLUME ["/data"]
EXPOSE 8080 25565

CMD ["node", "src/index.js"]
