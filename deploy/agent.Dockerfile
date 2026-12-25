# Image for the Docker runner: build with
#   docker build -t nakara-agent -f deploy/agent.Dockerfile deploy
# The claude binary is not baked in; Nakara mounts the host's read-only.

# The GitHub Connector's server, pinned: a new version changes both URLs and checksums.
FROM scratch AS github-mcp-amd64
ADD --checksum=sha256:47a084424b711175ab45c596722d8c1c0bbbde0d23002c02702d7fdf1c67da9c \
  https://github.com/github/github-mcp-server/releases/download/v2.4.2/github-mcp-server_Linux_x86_64.tar.gz /github-mcp-server.tar.gz
FROM scratch AS github-mcp-arm64
ADD --checksum=sha256:612118fc5c876ff6fdfee377584f482bdb95f352a502fa5821a72a3ade4b7908 \
  https://github.com/github/github-mcp-server/releases/download/v2.4.2/github-mcp-server_Linux_arm64.tar.gz /github-mcp-server.tar.gz
FROM github-mcp-${TARGETARCH} AS github-mcp

FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git gh ripgrep ca-certificates openssh-client \
 && rm -rf /var/lib/apt/lists/* \
 # Push over HTTPS with GH_TOKEN, even for remotes cloned as git@github.com.
 && git config --system url."https://github.com/".insteadOf "git@github.com:" \
 && git config --system credential."https://github.com".helper '!gh auth git-credential' \
 && git config --system --add safe.directory '*'
RUN --mount=type=bind,from=github-mcp,source=/github-mcp-server.tar.gz,target=/tmp/github-mcp-server.tar.gz \
  tar -xzf /tmp/github-mcp-server.tar.gz -C /usr/local/bin --no-same-owner github-mcp-server
