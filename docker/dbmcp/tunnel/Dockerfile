FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2

RUN apk add --no-cache openssh-client-default=10.2_p1-r2 \
  && adduser -D -u 1000 dbmcp

COPY tunnel.sh /usr/local/bin/tunnel.sh
RUN chmod 0555 /usr/local/bin/tunnel.sh

USER 1000:1000
ENTRYPOINT ["/usr/local/bin/tunnel.sh"]
