# The rootless Docker daemon for project services, with one change to the upstream image:
# rootlesskit moves to /usr/bin/rootlesskit. Ubuntu's host AppArmor policy
# (kernel.apparmor_restrict_unprivileged_userns=1) strips capabilities from any user namespace an
# unconfined process creates, and the host ships a `rootlesskit` profile, attached by path to
# /usr/bin/rootlesskit, that allows it. At /usr/local/bin (upstream's path) the profile does not
# attach and the daemon cannot start, even with --privileged.
FROM docker:dind-rootless
USER root
# fusermount3 loses its setuid bit: it is the image's one setuid-root binary, the daemon uses the
# kernel's own overlayfs and never needs it, and root in this container can write the host's
# /proc/sys (systempaths=unconfined), so no path to uid 0 may stay in the image.
RUN mv /usr/local/bin/rootlesskit /usr/bin/rootlesskit \
 && chmod u-s /usr/bin/fusermount3 \
 && mkdir -p /sock && chown rootless:rootless /sock && chmod 0750 /sock
USER rootless
# The API listens only on a unix socket in /sock, a named volume shared with the hub; no TCP port.
CMD ["dockerd", "--host=unix:///sock/docker.sock"]
