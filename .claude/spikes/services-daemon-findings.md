# Spike: a separate Docker daemon for project services

For the conductor designing the Services feature. It answers whether the hub can run per-project
Postgres, MySQL and Dragonfly containers through a Docker daemon of its own, without the host's
socket. Every answer below comes from a run on this host on 2026-11-04. The files that ran are in
`.claude/spikes/services-daemon/`, except its Dockerfile (quoted in full under Recommendation) and
`seccomp-services.json`, which moved to `services-host/` when the feature was built from them.

**Verdict: it works, with three costs.** A rootless `docker:dind-rootless` daemon runs as a compose
service with no `privileged`, no added capabilities and no host change. Each image needs one
change: rootlesskit has to live at `/usr/bin/rootlesskit`. The three costs:

1. **Per-container memory caps are not enforced.** Rootless dockerd without systemd has no cgroups,
   so `--memory` is recorded and then ignored. The only hard limit is `mem_limit` on the daemon
   container as a whole.
2. **uid 0 inside the daemon container could write the host's `/proc/sys`, which means host-root
   code execution.** The container needs `systempaths=unconfined`. The defence is that nothing in
   the container runs as or can become uid 0.
3. **Service containers can open connections out to the hub's listeners and the host's.**

## Host

|                 |                                                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Kernel          | Linux 7.0.0-34-generic, Ubuntu 26.04.1 LTS, x86_64, 16 cores, 60 GiB RAM, swap on                                                              |
| Docker          | Engine 29.8.1 (API 1.56), systemd cgroup driver, overlayfs, AppArmor plus the builtin seccomp profile, cgroupns                                |
| Image           | `docker:dind-rootless`, which ships dockerd 29.9.3 and rootlesskit 3.3.0                                                                       |
| cgroup          | v2 (`cgroup2fs`)                                                                                                                               |
| User namespaces | `kernel.unprivileged_userns_clone=1`, `user.max_user_namespaces=209118`, **`kernel.apparmor_restrict_unprivileged_userns=1`**                  |
| Host profiles   | `/etc/apparmor.d/rootlesskit` (`profile rootlesskit /usr/bin/rootlesskit flags=(unconfined) { userns, }`), the same for `podman` and `buildah` |
| Host uid 1000   | `patrick`; `/etc/subuid` is `patrick:100000:65536`                                                                                             |

## 1. Can a rootless daemon run as a compose service, and with what privileges?

**Yes.** Every relaxation below was needed. Each one was tested by running without it and watching
the daemon or a nested container fail.

| Configuration                                                                                   | Result                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image as shipped, nothing added                                                                 | `[rootlesskit:parent] error: failed to start the child: fork/exec /proc/self/exe: operation not permitted`. Docker's default seccomp profile refuses `unshare(CLONE_NEWUSER)`.                                                                                                                                                                              |
| + repo `seccomp.json` (default plus namespace and mount calls), AppArmor left at docker-default | The user namespace is created, then `setting up tap tap0 ... exit status 1` with no `/dev/net/tun`. Adding the device gives `failed to share mount point: /: permission denied`, because docker-default denies `mount`.                                                                                                                                     |
| + `apparmor=unconfined`                                                                         | `fork/exec /proc/self/exe: operation not permitted` again. This is Ubuntu's `apparmor_restrict_unprivileged_userns`: an unconfined, non-root process gets a capability-less user namespace (`unshare -U -r` gives `can't open '/proc/self/setgroups': Permission denied`). **`--privileged` fails the same way**, and so does `cap_add: SYS_ADMIN`.         |
| + rootlesskit moved to `/usr/bin/rootlesskit` (Dockerfile)                                      | The host's `rootlesskit` profile attaches by path (`/proc/self/attr/current` reads `rootlesskit (unconfined)`), and **the daemon starts** with `API listen on /sock/docker.sock`. The first nested container then fails: `unable to join session keyring: unable to create session key: operation not permitted`. Docker's default profile denies `keyctl`. |
| + `keyctl`, `add_key`, `request_key` allowed (`seccomp-services.json`)                          | `error mounting "proc" to rootfs at "/proc" ... operation not permitted`. Docker's masked `/proc` paths make the kernel refuse a fresh proc mount in a user namespace.                                                                                                                                                                                      |
| + `systempaths=unconfined`                                                                      | **Works.** Nested containers run.                                                                                                                                                                                                                                                                                                                           |
| + `no-new-privileges:true`                                                                      | Breaks: `newuidmap: Could not set caps`. newuidmap needs its file capabilities.                                                                                                                                                                                                                                                                             |

The configuration that works:

- `seccomp=seccomp-services.json`, which is the repo's profile plus the keyctl family
- `apparmor=unconfined`
- `systempaths=unconfined`
- `devices: /dev/net/tun`
- the relocated rootlesskit

No `privileged`, no `cap_add`, no `/dev/fuse`: the daemon uses the kernel's own overlayfs. The
setuid bit on `fusermount3`, the image's only setuid binary, is removed. Afterwards
`find / -perm -4000` returns 0.

What each relaxation buys, and what it opens:

| Relaxation                   | Buys                                                            | Opens                                                                                                                                                                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| namespace and mount syscalls | rootlesskit's user, mount and network namespaces                | the kernel's user-namespace and mount code to a uid-1000 process, the usual rootless-container risk                                                                                                                                                                                                |
| keyctl family                | runc's per-container session keyring                            | the kernel keyring syscalls                                                                                                                                                                                                                                                                        |
| `apparmor=unconfined`        | the host's `rootlesskit` profile can attach; mounts are allowed | no MAC confinement on the daemon container                                                                                                                                                                                                                                                         |
| `systempaths=unconfined`     | nested proc mounts                                              | `/proc` unmasked, with `/proc/sys` read-write. As uid 1000 nothing is writable (`core_pattern not writable`, `/proc/kcore` is `-r-------- root`). **As uid 0 it is host root:** `docker compose exec -u 0 services-host` printed `core_pattern writable`, and the host's `core_pattern` is global. |
| `/dev/net/tun`               | slirp4netns uplink                                              | tun devices in its own network namespace only                                                                                                                                                                                                                                                      |

What a compromised process can reach:

- **Inside a service container (for example pg17).** It is uid 0 there, with
  `CapEff 00000000a80425fb` in its own user namespace only. The uid map is `0 → 1000` and
  `1.. → 100000..`, so in host terms it runs as uid 1000 (patrick's uid) or 100000 and up (patrick's
  subuid range). It has the nested daemon's builtin seccomp. It cannot see `/sock`
  (`No such file or directory`), so it cannot reach the daemon API. It can reach the network
  (exit question 4) and the memory and pids its siblings share (exit question 7).
- **Escaped into the daemon container.** It is uid 1000 (`rootless`) with `CapEff 0` and
  AppArmor unconfined. It owns `/sock/docker.sock`, so it controls every project's service
  containers and volumes, though not the host's. One step from uid 0 there is host root through
  `/proc/sys`, and the only remaining route to uid 0 is newuidmap and newgidmap's file
  capabilities, or a kernel bug.
- **The host.** Its socket is never mounted. A process that escapes to the host lands as host uid
  1000, without the `docker` group (its groups are the container's gid 1000 only).

## 2. Can the hub reach the daemon's API, and what is the least exposure?

**Yes, over a unix socket in a shared named volume, with no TCP listener.**

dockerd runs with `--host=unix:///sock/docker.sock`. Passing a command that starts with `dockerd`
skips the entrypoint's default `tcp://0.0.0.0:2375`. The hub mounts the same volume at
`/services-sock`.

The socket shows up in the hub as `srw-rw---- bun 102374`. The daemon's uid 1000 is the hub
image's `bun` uid 1000, so the hub connects as the socket's owner. Probes against
`services-host:2375` and `:2376` give curl exit 7, connection refused.

The hub-side calls, from the real `ai-hub` image:

```
$ curl -s --unix-socket /services-sock/docker.sock "http://localhost/containers/json?all=1"
[]
$ bun -e 'const r = await fetch("http://localhost/info", { unix: "/services-sock/docker.sock" }); ...'
200 29.9.3 none false [ "name=seccomp,profile=builtin", "name=rootless", "name=cgroupns" ]
```

Bun's `fetch` takes a `unix` option, so the hub needs no Docker client library.

Why a socket and not TCP: the agent sandbox shared the hub's network namespace when this was
measured (`--share-net`, see parked "A sandboxed agent can call the hub's own HTTP API"; superseded
by the egress proxy: the sandbox now has a network namespace of its own, docs/services.md, "The
sandbox's network"). A TCP API on the compose network
would be reachable by every agent. TLS client certificates would close that gap only while the key
file stays outside the sandbox. The socket file sits in a path bwrap never binds, so agents
cannot see it. The design must keep it that way: agents also run as uid 1000, so a sandbox that
mounted `/services-sock` would hand them the daemon.

## 3. Starting the services, and how long they take

The script is `start-services.sh`, run inside services-host through the socket. Each service gets:

- a generated password (24 random bytes, base64)
- a named volume
- `--memory` (512m or 768m), which is recorded and not enforced (exit question 7)
- a TCP health check: `pg_isready -h 127.0.0.1`; `mysql -h127.0.0.1 -e 'select 1'`;
  `redis-cli -a ... ping`

Health checks use `--health-start-interval 200ms`. Times are in whole seconds, because busybox
`date` has no `%N`.

| Service            | Cold start (empty volume) to healthy, two runs | Warm restart (stop/start, volume kept) |
| ------------------ | ---------------------------------------------- | -------------------------------------- |
| postgres:17        | 2 s, 1 s                                       | 1 s                                    |
| mysql:8.4 (8.4.13) | 14 s, 20 s                                     | 2 s                                    |
| mysql:5.7 (5.7.44) | 12 s, 15 s                                     | 0 s                                    |
| dragonfly v1.30.0  | 1 s, 1 s                                       | 0 s                                    |

Image pulls through the daemon took 3–8 s each over the services network. The images live in the
`services_data` volume and survive daemon restarts.

Dragonfly notes:

- It needs 256 MiB of `--maxmemory` per thread. `--proactor_threads=2 --maxmemory=256mb` exits
  with `There are 2 threads, so 512.00MiB are required`, so the run used one thread.
- It logs `Weird error 1 switching to epoll`: seccomp refuses io_uring, and it falls back to
  epoll.

## 4. Who can reach the services, and at what address

Services publish fixed ports on the daemon (`-p 15432:5432` and so on). rootlesskit's builtin port
driver listens on the daemon container's interfaces, and **clients use `services-host:<port>`**.
The port stays the same across stop/start and across daemon restarts. The container IPs
(172.17.0.x) live inside the daemon's network namespace and cannot be reached from outside.

The hub should allocate one port per service instance and store it.

| From                                                         | Result                                                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------- |
| hub (default + `services` networks), `probe.ts` with Bun TCP | 15432, 13306, 13307, 16379: connected                            |
| `outsider` (default network only)                            | `services-host` does not resolve. By IP (192.168.80.2:15432): no |
| `neighbour` (on `services`)                                  | all four open                                                    |

The network is the boundary: anything on `services` reaches every service, and the password is
the only gate. When this was measured, agents reached the services because they shared the hub's
network namespace, which was intended then. Superseded by the egress proxy: an agent now reaches a
service only through the relay port the hub opens for its launch (docs/services.md, "The
sandbox's network").

The databases see every client as `172.17.0.1`, because the port driver loses the source address.
Host-based rules inside a database cannot tell one caller from another.

**Outbound from a service container (dfly), all reachable:**

- the hub's listener on the services network: `hub:3200` answered `hub-api-standin`. The real
  hub's API on that interface acts as the owner (parked "Auth is a stub").
- the host's own listeners through the network gateway: `192.168.80.1:22` (sshd) open
- the internet: `1.1.1.1:443` open

The daemon's loopback is closed (`10.0.2.2`, from `--disable-host-loopback`).

## 5. Provisioning: idempotent, isolated, recreated after a wipe

The script is `provision.ts`, run in the hub image with Bun's built-in `SQL` client for both
Postgres and MySQL.

**Postgres:**

- check `pg_roles`, then `CREATE` or `ALTER ROLE proj_x LOGIN CREATEDB PASSWORD '...'`
- check `pg_database`, then `CREATE DATABASE proj_x OWNER proj_x`, treating `42P04` as already
  done
- `REVOKE CONNECT, TEMPORARY ... FROM PUBLIC`

**MySQL:**

- `CREATE USER IF NOT EXISTS`, then `ALTER USER ... IDENTIFIED BY`
- `CREATE DATABASE IF NOT EXISTS`
- `GRANT ALL ON proj_x.*`, and on `proj\_x\_%`.* for scratch databases

Results:

- **Idempotent.** Run 1: `role created, database created`. Runs 2 and 3: `role existed, database
existed`, and the MySQL steps print `ensured` with no error.
- **Scratch databases.** Postgres `proj_a` ran `CREATE DATABASE proj_a_scratch1`: OK. In MySQL,
  `proj_a` created `proj_a_s1`: OK, and `other_db`: `1044 Access denied`.
- **Cross-project access, MySQL 8.4 and 5.7.** `proj_b` connecting to `proj_a` or `proj_a_s1`
  gets `1044 Access denied`.
- **Cross-project access, Postgres, before the fix.** `proj_b → proj_a` gets `42501 permission
denied`. **But `proj_b → proj_a_scratch1` succeeded, and `proj_b → postgres` succeeded.** A
  database a project role creates gets PUBLIC CONNECT by default. ACLs are not copied from the
  template, and event triggers do not fire on CREATE DATABASE.
- **The fix that ran.** A `pg_hba.conf` (`services-daemon/pg_hba.conf`) with one regex line per
  project: `host "/^proj_a(_.+)?$" proj_a all scram-sha-256`. It needs PostgreSQL 16 or later.
  After `pg_reload_conf()`, all three cross-project attempts get `28000 no pg_hba.conf entry`.
  The hub has to rewrite this file and reload on every project add, and again after every new
  volume, because a fresh data directory brings back the image's default. The alternative is one
  Postgres container per project.
- **Wipe.** Removing the containers and volumes, cold-starting, and provisioning again gave
  `role created, database created` and `tables: 0` in `proj_a` on all three servers. Before the
  wipe each had 1 table. The wipe also reset `pg_hba.conf`: `proj_b → postgres` was OK again.

## 6. Two MySQL versions side by side

**Both run at once, and one client reaches both.** `mysql:5.7` exists for amd64 and ran as 5.7.44
next to 8.4.13. The same Bun `SQL` client connected to both.

The difference is authentication:

- 5.7 creates users with `mysql_native_password`, which works with or without TLS.
- 8.4 uses `caching_sha2_password`. A plain first login fails with
  `ERR_MYSQL_PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`. **With TLS it works**: `tls: { rejectUnauthorized:
false }` against the server's self-signed certificate gave cipher `TLS_AES_128_GCM_SHA256`.
- After one TLS login, a plain login works too, until the server restarts and its cache empties.

So the hub, and any client an agent runs, must use TLS with 8.4. Admin root worked plain only
because the health check had already warmed its cache.

## 7. Failure modes

**The daemon container restarts or is recreated.** `docker compose restart services-host` took
2 s. The API was back at 3 s, and pg17 was healthy at 3 s.

- Containers with `--restart unless-stopped` (pg17, dfly) came back on their own.
- Containers without a restart policy (my84, my57) stayed `Exited (0)`. They shut down cleanly,
  and Postgres recovered healthy.
- Recreating the container (`up -d` after a compose change) behaved the same way, because images,
  containers and volumes are all in `services_data`.
- Docker's default 10 s stop grace would SIGKILL rootlesskit, and every database with it, once
  shutdown takes longer than that. The block sets `stop_grace_period: 60s`.

**The host reboots.** Not run. The host's Docker is `enabled` in systemd, and services-host has
`restart: unless-stopped`, so a reboot ends in the same state as the restart above. That is
inferred, not proven. The hub should reconcile on start, starting every service it expects to be
up, rather than lean on restart policies.

**A per-container memory cap is hit.** Nothing is enforced:

```
$ docker run --memory 64m alpine:3 dd if=/dev/zero of=/dev/null bs=300M count=1     # via the services daemon
314572800 bytes (300.0MB) copied ... dd-exit=0       oomkilled=false memory=67108864
$ docker run --memory 64m --memory-swap 64m alpine:3 dd ... bs=300M count=1           # host daemon, control
Killed
```

`docker info` through the daemon reports `CgroupDriver none`, `MemoryLimit false`, and
`WARNING: Running in rootless-mode without cgroups. Systemd is required to enable cgroups in
rootless-mode.` The same happens with `--exec-opt native.cgroupdriver=cgroupfs`. Moby gives a
rootless daemon cgroups only through systemd.

**The aggregate cap is hit.** The daemon container ran with `mem_limit: 3g` and
`memswap_limit: 3g`, plus four 1 GB `dd` processes in one nested container:

- The kernel's memcg OOM killer killed 3 of them, the largest processes
  (`Killed process ... (dd) anon-rss:863744kB, UID:1000`; `memory.events: oom_kill 3`).
- Every database stayed up, because here the hog was the biggest process. With a database as the
  biggest, the database dies.
- **Docker then marked every nested container `OOMKilled=true`, including pg17, my84 and dfly,
  which were never touched.** The host flagged the daemon container the same way. The flag cannot
  tell which service caused an OOM.

Four idle services used about 558 MB of the daemon container's `memory.current`.

## Recommendation

**Use rootless dockerd (`docker:dind-rootless`) with the relocated rootlesskit**, as the
`services-host` block below. This block and its files are the ones the final run used, and it
came up clean.

Podman was not tried. It would need the same AppArmor attachment (the host's `podman` profile
attaches only at `/usr/bin/podman`), the same seccomp and `/proc` relaxations, and the same
writable cgroup for real per-container caps. It would remove none of the three costs.

`services-daemon/Dockerfile`:

```dockerfile
FROM docker:dind-rootless
USER root
RUN mv /usr/local/bin/rootlesskit /usr/bin/rootlesskit \
 && chmod u-s /usr/bin/fusermount3 \
 && mkdir -p /sock && chown rootless:rootless /sock && chmod 0750 /sock
USER rootless
CMD ["dockerd", "--host=unix:///sock/docker.sock"]
```

The compose block, from `services-daemon/compose.yml`, with comments trimmed. `seccomp-services.json`
is the repo's `seccomp.json` plus `{"names": ["keyctl", "add_key", "request_key"], "action":
"SCMP_ACT_ALLOW"}`.

```yaml
services:
  services-host:
    build: { context: . }
    restart: unless-stopped
    volumes:
      - services_sock:/sock # the API: a unix socket, nothing else
      - services_data:/home/rootless/.local/share/docker # images, containers, service volumes
    security_opt:
      - seccomp=./seccomp-services.json
      - apparmor=unconfined
      - systempaths=unconfined
    devices:
      - /dev/net/tun
    mem_limit: 3g
    memswap_limit: 3g
    pids_limit: 4096
    stop_grace_period: 60s
    networks: [services]
  server: # the hub: add these two lines to the existing service
    volumes:
      - services_sock:/services-sock
    networks: [default, services]
networks:
  services: {} # not internal: the daemon pulls images through it
volumes:
  services_sock: {}
  services_data: {}
```

Design consequences that follow from the runs:

- **Addresses.** Clients use `services-host:<port>`. The hub allocates and stores one published
  port per service instance, and that port is stable.
- **Memory.** Size each service through its own configuration (`shared_buffers`,
  `innodb_buffer_pool_size`, Dragonfly `--maxmemory` at 256 MiB per thread). Use the daemon's
  `mem_limit` as the hard ceiling over all of them. Never read `OOMKilled` from this daemon.
- **Postgres isolation.** Either one container per project, or per-project regex lines in
  `pg_hba.conf` that the hub rewrites and reloads on every project add and every fresh volume.
  The `REVOKE CONNECT` alone leaves scratch databases and `postgres` open to other projects.
- **MySQL 8.4 needs TLS** from every client. 5.7 does not.
- **Restarts.** The hub reconciles services on start, and gives them `--restart unless-stopped`.
- **The socket volume stays out of the agent sandbox.**

## Remaining risks

1. **uid 0 in services-host is host root.** `systempaths=unconfined` leaves the host's
   `/proc/sys/kernel/core_pattern` writable to uid 0, and the nested proc mounts cannot work
   without it. The defences are that every process runs as uid 1000, no setuid binary is left,
   and a compose `exec -u 0` is never used. The remaining route is newuidmap and newgidmap's
   CAP_SETUID and CAP_SETGID file capabilities, or a kernel bug. `cap_drop` was not tried; on
   paper it does not help, because sysctl writes are checked against uid, not capabilities.
2. **An escape lands as patrick's uid.** The daemon's uid 1000 and subuids 100000–165535 are
   patrick's on the host. The next step is to rebuild with an unused uid (for example 2000 with
   subuids from 200000) and give the hub the socket through a group (`dockerd -G`, compose
   `group_add`). Not run.
3. **Service containers can open connections to the hub's API and the host's listeners.** The hub
   API is the owner (auth stub), and the host's listeners include sshd. Candidate fixes, both not
   run: a DOCKER-USER rule inside the daemon's network namespace that drops NEW connections from
   `docker0`, or a hub that does not listen on the services network.
4. **No per-service hard memory caps.** Real caps need the systemd cgroup driver, which means a
   systemd user instance in services-host and a delegated, writable cgroup. That is
   `cap_add: SYS_ADMIN` or `privileged`, which would make risk 1 worse. Alternatively, install
   Sysbox on the host, which is a host change. Neither was run.
5. **The setup depends on the host.** It works because Ubuntu ships `/etc/apparmor.d/rootlesskit`
   attached to `/usr/bin/rootlesskit`. A host without that profile, but with the userns
   restriction on, needs the sysctl turned off or a profile loaded by root.
6. **Agents can reach every service's port.** The password is the only gate between projects
   (exit question 4), and the database sees one source address for every caller.

## A finding outside this spike: the hub container

The hub's own container runs with `systempaths=unconfined` and the repo `seccomp.json`. Run as
uid 0 with those options, the `ai-hub` image printed `uid0: core_pattern writable`, and it ships 11
setuid binaries (`su`, `mount`, `umount`, `passwd`, `chsh`, `chfn`, `gpasswd`, `newgrp`, `chage`,
`expiry`, `unix_chkpwd`). That makes item (3) of parked "Agent sandbox: what the confinement leaves
open" sharper than it reads now: from the hub container, uid 0 is one step from host root, not
just more kernel surface. It was recorded here and not fixed.
