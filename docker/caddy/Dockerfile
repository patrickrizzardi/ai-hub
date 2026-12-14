# The hub's TLS front door on the LAN (compose.yml `caddy`, docs/lan.md): Caddy with the
# caddy-dns/cloudflare module, which answers Let's Encrypt's DNS-01 challenge through Cloudflare's
# API, so the certificate needs no port open to the internet. The stock image has no DNS modules,
# so this one is built with xcaddy.
#
# To move to a new release, change CADDY_VERSION and both digests together: the digests are the
# multi-arch index digests `docker buildx imagetools inspect caddy:<version>-builder` (and
# -alpine) prints. The module's version is a tag of github.com/caddy-dns/cloudflare.

# cspell:words xcaddy

ARG CADDY_VERSION=2.11.7
ARG CLOUDFLARE_MODULE_VERSION=v0.2.4

FROM caddy:${CADDY_VERSION}-builder@sha256:c4cd20eaa0b69112fd5d4f721ffc9671687e1d5d0b155c8620cf7546dbef94c0 AS builder
ARG CADDY_VERSION
ARG CLOUDFLARE_MODULE_VERSION
RUN xcaddy build "v${CADDY_VERSION}" \
  --with "github.com/caddy-dns/cloudflare@${CLOUDFLARE_MODULE_VERSION}"

FROM caddy:${CADDY_VERSION}-alpine@sha256:e70b164da81ef698b3ad19af799ea6086ce6d9e48ed4079eb9fe26f6fbf14ee5
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
# no file capability: the container binds an unprivileged port and holds no capability, and the
# kernel refuses to run a binary whose file capability the container cannot grant
RUN setcap -r /usr/bin/caddy
# the build fails here, not at the first certificate, if the module did not make it in
SHELL ["/bin/ash", "-o", "pipefail", "-c"]
RUN caddy list-modules | grep -qx 'dns.providers.cloudflare'
