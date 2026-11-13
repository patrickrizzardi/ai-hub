# The sshd the host-access tests log in to (compose.test.yml `sshd-test`, server/modules/hostAccess):
# three accounts, one probe, keys made when it starts. Test infrastructure only; it publishes no
# port and holds nothing of the hub's.
FROM debian:trixie-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-server \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /run/sshd

# '*' is a password nothing matches: the accounts are not locked (sshd refuses a locked account
# even for a key) and no password can log in
RUN for account in observe admin denied; do \
    useradd --create-home --shell /bin/bash --password '*' "$account"; \
  done

COPY sshd_config /etc/ssh/sshd_config.test
COPY probe-wrapper.sh /usr/local/bin/probe-wrapper
COPY generate-fixtures.sh entrypoint.sh /usr/local/bin/
COPY probes/ /opt/probes/
RUN chmod 755 /usr/local/bin/probe-wrapper /usr/local/bin/generate-fixtures.sh \
    /usr/local/bin/entrypoint.sh /opt/probes/*

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
