ARG VIAPROXY_IMAGE=ghcr.io/viaversion/viaproxy@sha256:8534f391e229768b480275f667f5456fae398e7582a10e39432e1cf2b10c7f65
FROM ${VIAPROXY_IMAGE}

USER root

ADD --checksum=sha256:141d61b1724f5e35e89b613f480de4bc1e2963c5f6dd6f1c6e3aa2cd553847c9 \
  https://download.geysermc.org/v2/projects/geyser/versions/2.11.2/builds/1234/downloads/viaproxy \
  /opt/mc-bedrock/Geyser-ViaProxy.jar
COPY bedrock/entrypoint.sh /opt/mc-bedrock/entrypoint.sh
COPY bedrock/viaproxy.yml /opt/mc-bedrock/viaproxy.yml
RUN chmod 0755 /opt/mc-bedrock/entrypoint.sh

ENTRYPOINT ["/opt/mc-bedrock/entrypoint.sh"]
