ARG BASE_IMAGE=ubuntu:24.04

FROM ${BASE_IMAGE} AS mod-builder

ARG APT_MIRROR=

RUN set -eux; \
    if [ "$APT_MIRROR" = "tencent" ]; then \
      sed -i \
        -e 's|http://archive.ubuntu.com/ubuntu|http://mirrors.cloud.tencent.com/ubuntu|g' \
        -e 's|http://security.ubuntu.com/ubuntu|http://mirrors.cloud.tencent.com/ubuntu|g' \
        -e 's|http://ports.ubuntu.com/ubuntu-ports|http://mirrors.cloud.tencent.com/ubuntu-ports|g' \
        /etc/apt/sources.list.d/ubuntu.sources; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl openjdk-21-jdk-headless unzip; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /build/afk-miner
COPY mods/afk-miner ./

RUN --mount=type=cache,target=/root/.gradle set -eux; \
    curl -fsSL https://mirrors.cloud.tencent.com/gradle/gradle-9.5.0-bin.zip -o /tmp/gradle.zip \
      || curl -fsSL https://services.gradle.org/distributions/gradle-9.5.0-bin.zip -o /tmp/gradle.zip; \
    unzip -q /tmp/gradle.zip -d /opt; \
    attempt=1; \
    until /opt/gradle-9.5.0/bin/gradle --no-daemon clean build stageBundle; do \
      if [ "$attempt" -ge 3 ]; then exit 1; fi; \
      attempt=$((attempt + 1)); \
      echo "Gradle dependency download failed; retrying ($attempt/3)"; \
    done; \
    mkdir -p /bundle; \
    cp build/bundle/* /bundle/; \
    for archive in /bundle/*.jar; do unzip -tq "$archive"; done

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
COPY --from=mod-builder /bundle ./bundled-mods/afk-miner

ENV NODE_ENV=production \
    DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=8080

VOLUME ["/data"]
EXPOSE 8080 25565

CMD ["node", "src/index.js"]
