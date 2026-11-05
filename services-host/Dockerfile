# The rootless Docker daemon that runs project services (compose service `services-host`,
# docs/services.md). Three changes to the upstream image:
#
#  - rootlesskit moves to /usr/bin/rootlesskit. Ubuntu's host AppArmor policy
#    (kernel.apparmor_restrict_unprivileged_userns=1) strips capabilities from any user namespace an
#    unconfined process creates, and the host ships a `rootlesskit` profile, attached by path to
#    /usr/bin/rootlesskit, that allows it. At /usr/local/bin (upstream's path) the profile does not
#    attach and the daemon cannot start, even with --privileged.
#  - fusermount3 loses its setuid bit and unix_chkpwd its setgid bit: they are the image's only
#    setuid and setgid binaries (setuid root and setgid shadow), the daemon uses the kernel's own
#    overlayfs and logs nobody in, and root in this container can write the host's /proc/sys
#    (systempaths=unconfined), so no path to uid 0 or to another group may stay in the image.
#    newuidmap and newgidmap keep their file capabilities, which rootlesskit needs.
#  - the daemon's user is uid and gid 2000 with subordinate ids 200000-265535, ids the host's own
#    user (1000, subordinates 100000-165535) does not hold, so a process that escapes a service
#    container or this one lands on the host as nobody's uid. The unused dockremap entries go, so
#    no other range overlaps.
#
# The API is a unix socket in /sock, a named volume the hub mounts; there is no TCP listener. The
# socket is the daemon's uid 2000 with group 2000, mode 0660, and the hub joins group 2000
# (compose.yml group_add) to use it.
# cspell:words chkpwd
FROM docker:29.9.3-dind-rootless
USER root
RUN mv /usr/local/bin/rootlesskit /usr/bin/rootlesskit \
 && chmod u-s /usr/bin/fusermount3 \
 && chmod g-s /usr/sbin/unix_chkpwd \
 && sed -i 's/^rootless:x:1000:1000:/rootless:x:2000:2000:/' /etc/passwd \
 && sed -i 's/^rootless:x:1000:$/rootless:x:2000:/' /etc/group \
 && printf 'rootless:200000:65536\n' > /etc/subuid \
 && printf 'rootless:200000:65536\n' > /etc/subgid \
 && chown -R rootless:rootless /home/rootless \
 && mkdir -p /sock && chown rootless:rootless /sock && chmod 0750 /sock
COPY --chmod=0755 entrypoint.sh namespace-start.sh /usr/local/lib/services-host/
USER rootless
ENTRYPOINT ["/usr/local/lib/services-host/entrypoint.sh"]
