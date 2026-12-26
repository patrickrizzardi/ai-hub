# Services

<!-- cspell:words CGNAT FLUSHDB innodb keyctl NOBYPASSRLS NOCREATEROLE NOREPLICATION NOSUPERUSER -->

Reader: an engineer building or changing the Services feature, and the one who maintains it later.

> **Services are for testing only.** Do not keep production data in them: a wipe, an upgrade or a
> lost volume erases it. The Services page and the attach dialog say the same at their top.

Services are the databases and caches the hub runs for its sandboxed agents so a project's tests and
dev server have something to talk to. The hub starts them as real containers, one per project, creates each
project's users and databases, and hands the agent connection details as environment variables,
with the superuser of the project's own instance among them.
The agent never touches Docker. Postgres, MySQL and Dragonfly (the Redis protocol) ship first; a
fourth service is one definition file and one registry line.

Evidence for the choices below is in `.claude/spikes/services-daemon-findings.md` and
`.claude/spikes/services-network-findings.md`; where they describe the agent sandbox sharing the
hub's network, that is historical, replaced by the egress proxy below. Decided:
`git log --grep='Services design from the daemon'`.

## Where the containers run

A second Docker daemon, rootless, runs as its own compose service (`services-host`). The host's
Docker socket is never mounted into the hub, because that socket is root on the machine. The hub
reaches the daemon over a unix socket in a shared volume. There is no TCP listener, and the socket
volume is not mounted into any agent sandbox.

- The daemon's container is not privileged and adds no capabilities. It needs the repo's seccomp
  profile plus `keyctl`, `add_key` and `request_key`, `apparmor=unconfined`,
  `systempaths=unconfined` and `/dev/net/tun`. Each was tested by removing it.
- Its rootlesskit binary lives at `/usr/bin/rootlesskit`, the path the host's AppArmor profile
  attaches to. The daemon runs as a uid the host's user does not use.
- Memory is capped for the daemon as a whole (`mem_limit`, with `memswap_limit` equal), by
  `SERVICES_HOST_MEMORY` in compose, 8 GB when unset. It is one share of the stack's 50 GB: every
  other service carries a cap too, and the defaults sum to 49.5 GB (comment on `server` in
  compose). A cap on one service container is ignored
  under rootless, so each service is sized through its own configuration: Postgres for 512 MB
  (`shared_buffers` 128 MB), MySQL for 768 MB (`innodb_buffer_pool_size` 256 MB) and Dragonfly for
  256 MB (`--maxmemory`). Every instance is one project's, so the cap is shared by every instance
  running at once: three MySQL instances (2,304 MB) and one Postgres (512 MB) fill 3 GB. The idle
  timer stops an instance no session holds, so what counts is the instances in use at the same
  time. The hub never reads `OOMKilled` from this daemon, since a container-wide kill marks every
  service.
- Services are created with `--restart unless-stopped`. The daemon's stop grace period is 60
  seconds so databases are not killed mid-write.
- Service containers must not open new connections to the hub or the host. A rule inside the
  daemon's network namespace drops new connections from the container bridge.

## The catalog and the settings

The catalog is code: a registry of service definitions. A definition declares the official image
repository, the default port, how a version maps to an image tag, the health check (whose start
period is always the hub's 1 hour ceiling, which sends no admin password, so changing that password cannot fail it, and which log lines are only its own probes), the
configuration flags that size it, the values it exposes (host, port, user, password, database,
URL, and the admin), and how it provisions and removes a project's user and database.

Every service runs one container per project, service and version, so no project can see
another's databases, a flush or a drop affects only that project, and the instance's superuser is
safe to hand to the project (below). The oldest MySQL it works with is 5.7.6 (`CREATE USER IF NOT
EXISTS`); a read's own time limit (`max_execution_time`, from 5.7.8) is set only on a server that
has it, and every other statement is bounded by its lock wait and the connection's deadline alone.

Settings › Services is global. Each catalog row has an on or off switch, off until the owner
switches it on, and a list of allowed versions. A version is a tag of the official image repository, chosen by the owner; no other
registry is accepted. The default is the newest major version. A version the owner adds is looked
up on the image's registry before it is saved (`server/modules/services/imageTags.ts`): the
definition names the registry (Docker Hub for Postgres and MySQL; GitHub's registry for Dragonfly,
whose `docker.dragonflydb.io` redirects there), and the lookup is the registry API's anonymous pull
flow, a token from the realm the registry names, then the tag's manifest. A tag the registry does
not have is refused with the code `versionNotFound`; one it could not be asked about (no answer in
5 seconds, a 429 or a 5xx) is saved and answered as unverified, and is pulled at its first use.
The answer names, for each version added, the registry it was looked up on. The
hosts are the definition's, a realm on any host the registry does not list is refused, no redirect
is followed, and an answer is kept 10 minutes (exists) or 1 minute (not found). The same page holds the idle timeout (1 to 1,440 minutes, or 0 for never; the stored
value, else `HUB_SERVICE_IDLE_MINUTES`, else 30) and shows the instances the signed-in account sees
(below) with their state, version, port and memory. A service's switch cannot be turned off while any project attaches it, and a
version cannot be removed from the list while an attachment uses it. The refusal names only the caller's own projects and counts other accounts' projects without naming them. Wipe data is blocked while any
lease holds the instance (a session's, but also an attach or an edit under way); Stop stays
allowed, since the next turn starts it again. A wipe deletes every database on the instance, which
is the project's alone, and gives it a new admin password. An instance whose start shows a
recovery (below) is tagged Recovering, with a clock against the 10 minutes and its start's log open
under the row: the log keeps the lines the pushes have brought (each push carries the last ten, and
the page adds the ones it has not seen), can be paused, and goes quiet with how long no line has
come; Stop is offered then, Wipe data is not. The page remembers the log of a start that recovered
until the instance stops, in the browser's memory only, so a reload loses it. The approved mockups
are in `docs/mockups/services/`.

## Who sees an instance

Every instance is one project's (`serviceInstances.projectId`), and an account sees and acts on an
instance only when it owns that project (`server/modules/services/instanceAccess.ts`). Nothing is
stored for this: it is read from the projects each time.

- `GET /service-instances` lists only those instances, and start, stop and wipe check the same rule
  first. An instance the account may not see answers exactly as one that does not exist (404,
  `No service instance <id>`), so an id never tells another account's instance from a missing one.
- Pushes go to the account that owns the instance's project, one change after another in order.
  The instance's `failure` (the container's last log lines) names only that project's users and
  databases.
- The hub tools reach an instance only through the calling session's project's own attachments, and
  the hub's own work (a launch, an attach, the idle timer) acts by ids it read from rows it owns.
- A row with no project is a shared MySQL instance (one per version) from before every service ran
  one instance per project; migration 96 moved its attachments to instances of their own projects
  and left the row to the hub's start, whose reconcile retires it (below). Nobody sees it.

## Instances, leases and the one door

An instance is one container. Its state is `stopped`, `starting`, `running`, `stopping` or `failed`
(with the container's last log lines, scrubbed of the instance's admin password before they are
stored, shown or logged). A failed instance keeps those lines until it is started again or has
really stopped, and gets no idle timer. Dragonfly's data lives in a named volume, so a
stop loses nothing; only the explicit wipe action deletes data, and the instance then records when
(`wipedAt`) until a start puts its fresh volume in use. Postgres's and MySQL's data lives in RAM (a
tmpfs at the data path, no volume: 6 GB for Postgres, 2 GB for MySQL, ceilings that fit the
services daemon's 8 GB cap only because pages count when used). Postgres runs with `fsync`,
`synchronous_commit` and `full_page_writes` off; MySQL with `innodb_flush_log_at_trx_commit=0`,
`sync_binlog=0`, the doublewrite buffer and the binary log off. A stop, a restart of the container
or of the services daemon empties them, and the next start provisions the project's users and empty
databases again (below). An instance
made before this is made again on the tmpfs at its next start, or at the hub's start when it is
running, and its old volume is removed (`start.ts`, `reconcile.ts`). Tested (card #2050): a suite's `DROP DATABASE
... WITH (FORCE)` forces a checkpoint per database, and 300 scratch databases took 141 s to drop on a
disk volume, 5.4 s with those settings on disk and 1.6 s on tmpfs. The test harness
(`server/test/template-database.ts`) drops a file's scratch database when the file ends whenever the
server runs with `fsync` off. The tmpfs's pages count against the services daemon's memory cap
(`SERVICES_HOST_MEMORY`), which every instance shares, and a full tmpfs makes statements fail with
"No space left on device": a scoped test run uses well under 1 GB, one full suite peaked at 0.6 GB,
and six full suites at once peaked at 2.6 GB. State changes
reach the client as a "row updated" websocket message, like every other row.

`ensureRunning` is the one door. It is idempotent: a running instance returns at once, a stopped
one starts. The call waits for the image when the daemon lacks it (a pull has a limit of its own,
ten minutes, which the module's `close()` ends; nothing calls it at the hub's shutdown yet), then for the container, the
health check and the start hooks: the container and the health check 60 seconds from the start's
beginning, the hooks 60 seconds of their own once the check passes. Every other call to the daemon has its own deadline (30 seconds, a ping 5, or a
stop's grace period more), so a daemon or a hook that hangs fails the start instead of holding it.
A start whose 60 seconds run out makes no daemon call after the one in flight, and its failure is
recorded and its container stopped once that call has answered, so the stop is the start's last
word to the daemon and nothing it began is left running. A container create or start whose 30
seconds run out is not closed: the hub gives up on it (the start fails) but keeps the request open
for 60 seconds more, so a daemon that goes on to carry it out answers it, and the failed start's
stop waits for that answer first. Without that wait the stop found nothing running, and the daemon
then finished the start behind a `failed` row. A daemon that has not answered after the 60 seconds
is not waited for further: its container is left to the next reconcile.

The one exception is a container that is running with its health check still `starting` when the
60 seconds are over: a database replaying its log after a crash (Postgres 18, 4.6 GB of log: 126 s)
is doing legitimate work, and stopping it only begins the replay again. The start keeps waiting for
it while its log shows something new: up to 10 minutes from its beginning, and again 10 minutes
(`STARTING_CAP_MS`) from each report whose log tail differs from the one before, so a replay that
keeps logging (Postgres writes a `redo in progress` line every 10 s) is allowed to finish, up to 1
hour in all (`STARTING_CEILING_MS`). The instance, still `starting`, carries a `recovery`: when the start began, how long it has gone on, and the container's last ten
log lines with the service's own health-check noise left out (Postgres logs two FATAL lines a
second for the check's probes, which would fill any short tail) and the admin password scrubbed.
It is held in the hub's memory and arrives like any change: in the answer of a GET, and as a "row
updated" message about every five seconds while the wait lasts; it is gone with the start, which a
restart of the hub also ends. A container the daemon reports unhealthy, exited or restarting, one whose log moved and then
showed nothing new for 10 minutes, one still `starting` at the 1 hour, or one still `starting` at
the 10 minutes with a log that never moved (a service that logs nothing while it recovers), fails
the start and is stopped, and the next start begins its recovery again, so a replay that needs more
than the hour cannot finish through the hub (a running container the daemon reports
with no health state, though it was made with a check, is waited for like one still `starting`; a
container that has no check, or is not running, fails at the 60 seconds with its status and health in
the reason); the failure's first line says which in words
(`startFailureReasons` in `shared/validation/Services.ts`; the Services page reads the still-starting and
exited ones). A stop of an instance that shows a recovery does not wait for the
start's lock: it ends the start at once (its callers get "It was stopped while it was starting",
error code `startStopped`, which is not a failure: the tool's cooldown does not apply), then stops
the container with its full grace and marks the instance stopped, its data kept. A wipe or a removal
does the same once its lease check passes (a wipe a session's lease refuses leaves the start alone),
so neither waits out the 10 minutes; the Services page still offers Stop, not Wipe data, while an
instance recovers. The module's close ends a start the same way but writes nothing: the row stays `starting` and the
container keeps running, for the next hub's reconcile to judge (no failure, no cooldown). The
recovery is dropped, and the instance pushed, the moment the health check passes, so the page does
not show Recovering while the start hooks run. The daemon only keeps the check
`starting` that long because every definition's health check has a start period of the same hour
(measured: a 120 s period went `unhealthy` at 124 s of the 126 s replay and `healthy` again
at 136 s); a stopped container made with another start period or health command is made again, over its volume and
with its admin password, before it starts. That password is in no other place, and the data
directory keeps the one it was made with, so the old container is renamed aside, the new one made,
and only then the old one removed; a start cut short part-way leaves the password in one of the
two, and the next start finishes the job (`containers.ts` `replaceContainer`, `settleReplacement`).
A wipe or a removal takes a container left aside with the instance's own. A wipe removes the
containers (which hold the admin password) before the volume, so it first sets `wipePending` on the
row and clears it once the volume is gone. A wipe whose removal the daemon refuses or does not
answer leaves the instance `failed` with "The wipe did not finish" and `wipePending` set; a start
then makes no container (it would get a new password the old data does not accept) and fails with
the same words until a wipe finishes. The health check runs inside the container, so `healthy` does not prove that the published address
reaches the server: every Postgres admin connection (`definitions/postgres.ts` `openAdmin`) retries
a refused or closed-before-established connection, and only that, every 0.5 s for up to 60 seconds
(`ADMIN_CONNECT_WAIT_MS`), and then fails naming the last refusal and the time waited; a server that
answers at once is not waited for. A provision's CREATE ROLE and ALTER ROLE run under a server-wide
advisory lock, since sessions of one project that launch together provision the same user side by
side, and Postgres fails concurrent writes to one role (tested: 10 of 12 failed without it).
Concurrent callers share one
start, guarded by a lock per instance. A failed start throws an error that carries the log lines and says whether the instance is still
there (`instanceKept`: false only when a first attach removed the instance it had made, so the lines
are nowhere else),
and the agent's turn does not run without its database: the turn fails with the run error kind
`service`, its reason and as many of the last log lines as fit in 1,000 characters. A container that restarted without the
hub (a daemon restart, its restart policy) runs its start hooks again on the next call, since what
they made in memory (Dragonfly's users) is gone.

Everything that needs a service goes through it: agent dispatch, the Settings page's Start button,
the REST start endpoint (`POST /service-instances/:id/start`, per instance, safe to call twice),
the hub tools below, and a terminal once one is built. The shared helper
`projectRuntimeEnv(projectId, { consumer, sessionId, signal })`
calls `ensureRunning` for everything the project attaches and returns its resolved service values
(`server/modules/services/runtimeEnv.ts`); the project's typed secrets come from the secrets store
beside it. The consumer decides what host and port a value resolves to: inside the sandbox it is
`127.0.0.1:<sandbox port>`, and for a process in the hub it is the daemon's published address.
A launch with no session (the owner's editor; a terminal, once one is built) leaves the project's
session-scoped attachments out, since there is no session to make the copies for: no variables, no
lease, no copies, and each is named in the result's `skipped` list. The project-scoped attachments
are served as ever. (`sessionScopeNeedsSession` stays as the guard in `databasesFor` that this
filter keeps unreachable.) A
sandbox port is chosen per launch: each instance gets the port its service usually listens on
(5432, 3306, 6379) unless an earlier one in the same launch took it, then the lowest free port from
1024, never the proxy's 3128. It also returns the sandbox's routes, each accepted only when its
target is the services host and a port in the instance port range, the passwords for the redactor,
and the leases, which it beats from the moment it takes them until the caller releases them, so a
start that pulls an image for minutes keeps them; a lease found expired at a beat is taken again.
No caller builds its own copy of this logic. An agent's turn calls it as it starts, only when the project attaches something (a project
with none launches as it did before services), puts the variables beside the project's typed
secrets (a name both hold is a bug, since attaching refuses it, and fails the turn), hands the
routes to the sandbox, adds the passwords and every value holding one (a URL, scrubbed whole under
its own name) to the turn's redactor, has the leases beaten every 30 seconds against their 90-second
life, and releases them when the turn ends, however it ends. Stop while the turn waits for its
services (for the project's lock, a start, a broken attachment's retry, a session's copies) ends the
wait at once: the leases go, the turn is recorded as stopped (not as an error), and a start goes on
for anyone else waiting on it, arming the idle timer when it finishes with no lease. The agent never
saw that turn, so nothing of it is lost: its first message and anything sent while it waited are
handed back as undelivered, so an interrupt starts the next turn with them, in order, and with no
note that a step was cut short. A variable whose name is reserved now (a name a later reserved list took) is left out
of the launch and logged, as a typed secret's is. A hub-run CLI with no project gets no
services: the token check (confined, with the egress proxy only) and the relevance picker and token
meter (no tools, outside the sandbox).

A running session holds a lease on its project's services, and a terminal, once one is built, will
hold one until it closes. A lease that misses its heartbeats expires. When the last lease on an instance ends, an idle
timer starts, and the instance stops when it runs out, unless a lease was taken or it stopped
running in the meantime, or a start finished while the stop waited and armed a timer of its own.
On start the hub reconciles: it pings the daemon, with waits between the pings
(`RECONCILE_RETRY_MS`), before it marks anything failed (the hub starts without the daemon, so the
two may come up in either order), and a ping the daemon takes and never answers waits
`PING_TIMEOUT_MS`, so the whole wait stays about a minute at most. Then it
adopts running service containers, runs the start hooks again where a container restarted, and
starts the idle timers. A row with no project (a retired shared instance) is removed instead: its
container, by force, then its data volume, then its row; a daemon that refuses leaves the row for
the next start. Its data was test data the projects' migrations make again on their own instances. Each row is judged under its own lock, since the routes already serve, and
a row the daemon fails on is logged and left while the rest are judged. Closing the module
(`Instances.close()`, which nothing calls at the hub's shutdown yet) while reconcile waits marks
nothing.

## Attachments, databases and credentials

A project attaches a service version and names one or more databases; the default name is a slug of
the project name (`ai-hub` becomes `ai_hub`). The routes and shapes are in
`shared/validation/ServiceAttachment.ts`; each refusal the attach dialog shows has its own error code. Attaching creates the databases and their users. The creation is idempotent and is
checked again on every start, so a wiped volume comes back with empty databases and the project's
own migrations only create tables.

Each database has a user and a password of its own (`attachmentRows.ts credentialsOf`). The first
database (the one the default variables carry) uses the attachment's own user, `hub_p<project id>`,
and its sealed password; every other database gets `hub_p<project id>_d<database row id>`
(`names.ts databaseUserOf`) and its own password, sealed in the secrets store the same way. Users
are named from ids, never from a database name, since provisioning brings an existing user's
password up to date and two databases must never reach one user. A new database's row id is taken
from its sequence before the server is provisioned, so the user is named before the row exists.
What each user can reach:

- **Postgres**: the role owns its one database, and CONNECT and TEMPORARY are taken from PUBLIC on
  it, so it cannot connect to a sibling database of its attachment. The role is
  `NOSUPERUSER NOCREATEROLE NOREPLICATION NOBYPASSRLS`, set on every provision. It keeps `CREATEDB`,
  the one way Postgres has to let a test suite make a scratch database per test file; a database a
  role makes that way gets Postgres's default ACL, CONNECT for PUBLIC, so another role on the same
  project's instance can connect to it, though not read its tables, which its maker owns.
- **MySQL**: database-level `ALL` on its one database and on its scratch pattern `<database>\_%`,
  never `GRANT OPTION`, no global privilege but `PROCESS` (granted `ON *.*`, the only scope MySQL
  has for it, on every provision so an existing login gets it on its next one), and nothing on
  another database. `PROCESS` lets a migration read `information_schema.INNODB_TABLES` with the
  project's own login, not the admin's; the instance is the project's alone and its agents
  already hold the admin login, so it shows them nothing new.
- **Dragonfly** has no databases: the attachment keeps its one ACL user, limited as the definition
  says (no `@admin`, no `@dangerous` beyond `KEYS`, `FLUSHDB`, `FLUSHALL` and `INFO`).

These limits are the project's ordinary login. Beside it, every attachment carries the instance's
own superuser in two variables, `adminUser` and `adminPassword`: Postgres's `postgres`, MySQL's
`root` and Dragonfly's `default`. A test suite uses them for privileged work on the project's own
instance, such as making a read-only login, granting it `SELECT` on views and checking that it
reads nothing else. The instance is the project's alone, so the superuser reaches nothing of
another project. Its password is the one the instance's container was made with; a launch reads it
from that container's environment (`Instances.adminTarget`, the daemon's inspect), which is the
one place it lives, so a wipe (a new container and a new password) reaches the next launch with no
other step. It is not sealed and not in any answer: an attachment's view, the preview, the Secrets
page's list and the hub tools name the variables and never the value. An agent that changes or
removes the admin's password locks the hub out of the instance: provisioning fails, the attachment
is marked broken, and a wipe or removing the attachment cures it, losing the data; the tool
descriptions tell the agent not to.

A variable that names a database (a `url`, a `database`) carries that database's user and password;
`host`, `port`, `user` and `password` variables carry the first database's, and `adminUser` and
`adminPassword` the instance's admin. Every password of the attachment, the admin's included,
joins a launch's redactor. A session's copy of a database is made by and for that
database's own user, and the sweep drops each database's ended copies with it.

Provisioning is one step that converges on what the rows say from any state, run by everything
about to rely on an attachment's users (`attachmentProvision.ts provisionUsers`): the start hook,
every launch and `services_start` (`ensureServed`), an edit before it acts, and an attach after it
creates. It reads the sealed passwords and never makes a new one for a user that has one, so running
it twice leaves the same users, grants and passwords. A database with no sealed password (a row
migration 89 filled: before it, every database shared the attachment's user) gets one sealed first,
under a row lock so two callers seal one. Then each user is made or brought up to date, and each
database is made its own user's alone, whatever held it before (the attachment's own user before
migration 89, or a user a crashed attach left): on Postgres its owner is set and every object in it
that another role of the same project owns is reassigned, in one transaction run inside that
database (REASSIGN OWNED there also reaches the other databases that role owns, which the same
transaction sets back before it commits, so none changes hands); on MySQL every grant another user of
the same project holds on it, its scratch pattern and its session copies is revoked. A failure
anywhere leaves each database either as it was or moved whole, and the next run finishes the rest.
Removing a database drops it, then its user, and the edit's rows delete its sealed password; a
Postgres role that still owns a database its agent made under a name no attachment names cannot be
dropped, and is kept `NOLOGIN` with no password, its data left in place. A failed edit that added a
database gives back to the attachment's own user what the new user was given (an agent's own
database the edit named), and drops the new user. On MySQL two names of one attachment must not
overlap: a database's scratch grant `<database>\_%` would otherwise reach a sibling database,
which has a user of its own. So attaching and editing refuse a name that equals another of the
attachment's, extends one with `_` and more (`shop_test` beside `shop`), or is extended by one
(`databaseNamesOverlap`; the definition's `namesCollide`); Postgres refuses equal names only. A drop
never takes a system schema; names that are, or whose scratch names could be, a system schema
(`mysql`, `sys`, `information`, `performance` and the schemas themselves) are refused. Postgres
refuses its template databases and the role names it reserves. A Postgres
user's password reaches the server only as a SCRAM verifier the hub computes, and the server does
not log the text of a failing statement.

The provisioning start hook that attaching registers, and the attach step around it, must meet
three rules:

- **A hook's passwords join the start's redactor.** A failed start stores, pushes and answers its
  reason, scrubbed of the instance's admin password only. A hook that provisions a project's user
  holds that user's password, and a server's error text can echo it (a failed `ALTER ROLE`, a
  refused `ACL SETUSER`), so the hook hands each password it uses to the start's redactor before
  its error can leave the hook.
- **What a crash left is the project's own.** An instance holds one project's data only, so a
  database a crash between an attach's provisioning and its rows left on it is that project's: the
  next attach of the same version finds the instance and provisions over what is there, and a name
  it attaches is its own again.
- **A failure takes back what this attempt made, and nothing else.** An attach and an edit that
  adds databases read the server before they provision (its databases, whether the project's user
  exists, the user's grants: `definition.ts snapshot`), and when they fail they read it again and
  undo the difference (`madeByAttempt.ts`, `revert`): the databases this attempt created, by their
  exact names (on Postgres only ones the project's role owns), the user if it created it (an
  attach's), the grants it added, and the grants it revoked given back. A database that was there
  before is never dropped, nor a scratch database beside it: an agent's own `analytics` on its
  project's Postgres, which an edit then names, survives the edit failing, and so does what a crash
  left that an attach or an edit took back, with its grant. An instance a crash left with an earlier
  attempt's databases keeps them and the user when a new attach fails.
- **A broken attachment does not stop its instance.** An attachment whose password will not open
  with the hub's key, or whose user the service refuses, is recorded on the attachment (`failure`,
  scrubbed, shown with it and logged: the cause alone, a clause the interface puts after "could not
  be made:", with `failureKind`, `password` for one trying again cannot cure and `provision` for one
  the next launch retries), and the start goes on: the instance runs, so the owner can look at it,
  stop it or wipe it, and removing the attachment works. Every launch of the project provisions it
  again and, when it fails, fails with the code `attachmentBroken` naming the attachment and why;
  the agent does not run. The message says what removing the attachment deletes.
- **Two runs of the hook at once are safe.** The hook runs on every start, and a restart's re-run
  and an attach can overlap, so creating a user or a database that
  another run is creating at the same moment ends with the user or database made once, never an
  error and never a second grant.

An attachment's scope is `project` (the default) or `session`, chosen when it is attached and not
changed afterwards (to change it, attach again and remove the old one). The service and version are
also fixed. A session-scoped attachment suffixes each database name with `_s` and twelve hex
characters of the session id's hash, the same on every launch of that session, so parallel agents in
one project do not collide; a name whose suffixed form the service would refuse is refused at
attach. A session keeps its copies between turns. Sessions are never deleted, so a session's copies
end when it is retired or moves to another project: every launch of the project drops, on each
running instance, the copies whose session is neither the project's (and not retired) nor holding
a lease there now. A crash or a service that was down between the end and that launch loses
nothing but time, and removing the attachment drops every copy with it.

Generated credentials are sealed secrets of kind `service`, one per database (the first database's
is the attachment's own), never typed and never shown. In Settings › Secrets, a project's environment entry can take its value from a
service: the owner picks the variable name (`DATABASE_URL`, `DB_PASSWORD`) and which value it
carries, and the hub looks it up on every launch; such a variable is an attachment's extra entry,
listed read-only beside the typed secrets (GET /api/v1/secrets/service-variables). A variable name is
unique in a project across typed secrets and every attachment's variables. The resolved password is
registered with the redactor like any held value, under its variable's name. An attachment cannot be removed while a session that leases it is
running. Attaching, editing and removing hold a lease of their own on the instance while they work,
so its idle timer cannot stop it under their statements, and every statement the hub sends a service
as its admin has a deadline (a wait for a lock, `ADMIN_LOCK_WAIT_SECONDS`, and one for the whole
connection, `ADMIN_WORK_MS`, both in `definition.ts`), so a
client holding a table lock cannot make a removal, and the project's launches queued behind it,
hang. Removing one deletes what the service keeps for it, after a confirmation that says so: the
project's whole instance, its container and data volume, including any database or key the
attachment does not list (an agent's own `analytics`, every Dragonfly key). An attachment owns its
environment variables, so they go with it.

One database can be removed from an attachment without the rest (`removeDatabases` in the edit).
The first database cannot, since the default variables carry it, so an attachment always keeps
one. The removal is refused while a session of the project holds the instance, as removing an
attachment is, and while any variable still carries the database (the refusal names them; point
them at another database or remove them first, which the same edit can do). The database is
dropped with its scratch databases and session copies (on Postgres, the databases the project's
role made under a name that extends it with `_`), never another attachment's and never one the
attachment keeps or the same edit adds: Postgres lets one attachment hold `shop` and `shop_test`,
and a database goes to its most specific owner among the names (`definition.ts databasesToDrop`),
so removing `shop` keeps `shop_test` and its scratch databases. On MySQL every grant of the
database's user that a removed name owns is revoked (its own, its scratch pattern, and each session
copy's), since MySQL keeps a grant after its database goes and it would reach a database of that
name made later for another of the project's users; the sweep of ended sessions' copies revokes the
same way for the copies it drops. The drop comes first and the rows after it;
when the provision, the drop or the rows fail, the attachment's databases are provisioned again
once a drop began, and the added databases this edit made are taken back (the rule above), so its
rows never name a database the server lost and the server never keeps one this edit made that no
row declares, and the answer (`editFailed`) leads with the databases that came back empty and
names any scratch database or session copy the drop took first, or says none lost its data; when
the rows were refused, `issues` names the fields and the message still says what happened to the
data. When making them again fails too, or the hub dies between the drop and the rows, the
attachment is left marked failed, so the project's next launch makes them again before its agent
runs; a failure a start of the instance recorded while the edit waited is kept. These refusals say
the cause in plain words; the database server's own line, scrubbed, is the error
body's `detail`. The answer lists every database dropped. The variable names
default to `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DATABASE_URL`,
`DB_ADMIN_USER` and `DB_ADMIN_PASSWORD` (Dragonfly's to `REDIS_URL`, `REDIS_HOST`, `REDIS_PORT`,
`REDIS_ADMIN_USER` and `REDIS_ADMIN_PASSWORD`), and the owner can rename them; a project that
attaches two services renames one's, since a name is unique in a project. Migration 96 gave each
attachment made before the admin variables existed its two, under these names, or the name with
`_<attachment id>` added where the project already had it. A
project's delete checks its worktrees first, then removes its attachments, each as above, and any
instance of its own that nothing attaches; it is refused, with nothing dropped, while a session holds
one, and refused again if any attachment or instance of the project is still there.

## The sandbox's network

The agent runs in its own network namespace with no interface but loopback. It goes out through an
egress proxy inside the hub process, reached over a unix socket bound into the sandbox, and each
allowed service gets one raw relay: a listener on a fixed `127.0.0.1:<port>` in the sandbox that
the hub forwards to that service. The hub dials the service by a name it resolves on each
connection, so a changed container address is harmless.

- The proxy (`server/modules/sandbox/egress.ts`) listens on a unix socket, `proxy.sock`, in the
  hub; the relay inside the sandbox listens on `127.0.0.1:3128` and pipes to it. It takes CONNECT for HTTPS and absolute-form requests for plain HTTP, one request per upstream
  connection, to ports 443 and 80 only (`EGRESS_PORTS` in `policy.ts`), and refuses anything else.
  Both forms end as a raw pipe once the upstream answers, so any other port would carry ssh, SMTP
  or a database's protocol; a refused port answers 403 and is logged.
- It accepts only a fully qualified host name: a literal address in any spelling, a single-label
  name (a compose service's) and a localhost name are refused before anything is resolved.
- It resolves the name itself and refuses the request unless every address is public
  (`server/modules/sandbox/policy.ts` lists the refused ranges, the container's own addresses and
  gateways among them), then connects to the address it checked, so rebinding the name gains
  nothing. A refusal answers 403 with its reason and is logged in the hub with the host and port,
  quoted, since the agent wrote them.
- Each launch is bounded: 256 open connections, a connect deadline, and an idle limit on proxied
  connections. A service pipe has no idle limit, since a database pool sits idle by design.
- The services a launch may reach are an input to the confinement (`services` on `confinedSpawn`),
  each a sandbox port from 1024 up, never 3128, and a target host and port the hub dials. The
  sandbox applies no policy to a route, since the hub chose it. The services module that builds
  the routes accepts a target only when its host is the configured services host (`SERVICES_HOST`)
  and its port is in the range it allocates instance ports from; that check lives there, and the
  sandbox is never loosened for a test instead.
- The agent cannot reach the hub's HTTP API, the compose Postgres and Dragonfly, the host's
  listeners or the cloud metadata address. It can reach public hosts over HTTP and HTTPS, and the
  service ports the hub opened for this launch.
- A tool that ignores the proxy variables has no network, and there is no DNS inside the sandbox.
  `ssh` remotes stop working.
- The proxy variables are reserved names a project secret cannot set, and the relay sets them over
  anything in the agent's environment. The relay starts outside the project directory with Bun's
  `.env` and `bunfig.toml` loading off, so a repository's own files cannot reach its environment.
- No sandbox shares the hub's network: every agent launch gets an egress network in a network
  namespace of its own (`bwrap.ts` passes `--unshare-all` and no `--share-net`; `confinedSpawn`
  is the only launcher). The relevance picker and the token meter run outside the sandbox, with no
  tools.
- The agent can still send a project secret to any public host over HTTPS. Closing that takes a
  domain allow-list in the proxy, which is one function.

## Hub tools

Two hub tools serve the services of the project the calling session works in
(`server/modules/claude/tools/services.ts`; the work is `sessions/hubServices.ts` over
`services/projectTools.ts`). They are built per run around the session's user and id like every hub
tool, take no project, instance or attachment id, and read the session's project from its row on
each call (so `change_project` is followed). Every row is loaded for that project and that user
together, so nothing of another project or user is reachable. They are granted by attaching them on
the agent's Tools tab, under the catalog's Services group, as the git tools are
(`attachedHubTools`), and each call checks the grant again. Starting an attached service is not
destructive, so neither tool has an owner approval path. Their descriptions follow
`.claude/rules/tool-descriptions.md`; the services tools carry no steering text in the platform
prompt: the descriptions are all the agent is told. Text that several hub tools share lives in the
tool blocks (`server/modules/claude/toolGroups/`, one module per block, each section keyed by the
tools it is true of): `git-tools` (`gitBlock.ts`), `ssh-tools` (`sshBlock.ts`), `agent-tools`
(`agentsBlock.ts`), `library-tools` (`libraryBlock.ts`), `lesson-tools` (`lessonBlock.ts`),
`owner-decision-tools` (`ownerDecisionBlock.ts`), `note-tools` (`noteBlock.ts`), `artifact-tools`
(`artifactBlock.ts`), `file-tools` (`fileBlock.ts`), `board-tools` (`boardBlock.ts`) and
`planning-tools` (`planningBlock.ts`); the per-agent `tool-map` block is built by `toolMap.ts`.

- `services_status` (read only, answers at once, asks no container): for each attachment, the
  service's catalog name, label and version; its instance's state as the hub last recorded it
  (`stopped`, `starting`, `running`, `stopping`, `failed`); for a failed instance, the stored
  reason and the container's last log lines; the databases as this session reaches them (a
  session-scoped attachment shows its `_s<tag>` copies); the variable names with the kind of value
  each carries (host, port, user, password, database, url, adminUser, adminPassword) and never a
  value; the notes a client
  library needs; the attachment's failure and its kind; how many of the project's own sessions
  hold the instance
  and whether this session's step does; and how to start it. A session with no project, or a
  project with no attachment, is told so and that the owner attaches services in the project's
  Credentials tab. An attachment that gives the step no variable is told so. A step that does not hold the
  instance is told that, if the service was attached after the step began, it has no variables for
  it until its next step (a lease can also be lost mid-turn, so the hub does not claim the
  variables are missing). The state is the row, so an instance whose container died since reads
  `running` until a start checks it.
- `services_start` takes one optional field, `service`, a catalog name of 1 to 32 characters (an
  empty string and null are refused), checked against the project's own attachments (a name the
  project does not attach, another project's included, is refused with the names it does attach).
  For each instance of the chosen attachments at once it calls `Instances.ensureRunning`, the one
  door a launch calls, and then, on that instance's own chain, provisions each of its attachments
  again (`ensureServed`, as a launch does, since a running instance's hooks do not run again), so
  one instance's retry waits for its own start and never for another's image pull. A running
  instance whose container is up changes nothing on the server (so the
  call is idempotent), a stopped or failed one is started, a container that restarted without the
  hub runs its start hooks again. A service the owner switched off, or a version no longer
  allowed, is refused for a start; an instance already up is returned before that check and left
  running. The call waits for the outcome, but no longer than the run's hub tool limit less a
  margin (`HubToolLimits.waitMs`, as `wait_for_agents` does), so its answer arrives before the
  CLI's own timeout: a start still going then is listed as starting and goes on, and the agent asks
  again. The call's abort signal (the turn's Stop, or the CLI's timeout) ends the wait at once with
  a refusal, and a signal that has already fired starts nothing; a start under way goes on for
  anyone else waiting on it. An attachment the owner removes while the call waits is named as
  removed, not as "no service attached".
- **The answer** is an error when any instance is not running (a start still going when the wait
  ran out is not one), when it could not be started or its container checked (the first line says
  "could not be started" or "could not be checked", then why: a refusal, a daemon that did not
  answer, a cooldown), or when an attachment is still not usable. A failed start answers with the
  instance's stored reason and the container's last log lines and leaves the instance `failed`; the
  next call starts it again. An attachment's cause and what can be done about it are said once, from
  its stored failure.
- **Cooldown.** After a start fails, a retry fails again, or the daemon does not answer (not after
  a refusal, which costs nothing to repeat and which the owner cures at once, nor after a start the
  owner's Stop ended, `startStopped`, whose message the answer gives, and which may be called again at once), the
  tool leaves that instance alone for 15 seconds (`COOLDOWN_MS`; the description says "a short cooldown"): a call
  within it answers the last failure with the seconds that remain and starts and retries nothing,
  so a looping agent does not keep a crash-looping instance's lock busy. An instance the owner has
  started since is no longer blamed. The cooldown is per instance, in the hub's memory; the owner's
  Start button and a launch never read it.
- **Leases.** The running step already holds a beaten lease on every instance its project attached
  when it began (`projectRuntimeEnv`, released by the turn), so `services_start` takes none of its
  own and drops none: `ensureRunning` takes no lease, and an instance the step holds cannot start
  its idle timer under the call. A second lease would have to be released by something other than
  the turn, and a call cut off by a Stop or a timeout could not be trusted to release it. A service
  attached after the step began is held by no lease: the call starts it and its idle timer starts
  when it is up, as for the Settings page's Start button; its variables and routes still arrive
  with the next step, since a sandbox's routes are fixed when it is spawned.
- **No secrets.** An answer holds names and states, never a variable's value or a password. Its
  free text (the instance's failure and log lines, an attachment's failure, a refusal) was scrubbed
  of the instance's admin password and the project user's when it was stored, and is scrubbed again
  before it is returned: with the user's redactor, which holds every sealed service password; and of
  the services host, the published ports of the project's instances, any IPv4 address, and every
  `hub_p<number>` and `hub_p<number>_d<number>` user name (the project's own, and another
  project's). The admin password is not sealed, so the user's redactor does not hold it; a stored
  text was scrubbed of it before it was stored. Not
  scrubbed: whatever else a service prints about itself in its log lines (its admin user's name, its
  container's own port and hostname). An attachment's stored failure is the plain cause alone
  (`attachmentProvision.ts`); the server's own line, with any address or user in it, stays in the
  hub's log, scrubbed of the passwords.
- **Cannot.** Stop or restart a running instance, wipe data, attach, detach, or change a setting.
  The descriptions say so and name where the owner does each: Settings › Services (start, stop or
  wipe an instance, switch a service off, the allowed versions) and the project's Credentials tab
  (attach or detach, add databases and variables).

## Proof of a pull request

The sections below cover what lets Chief review a pull request from its proof instead of its diff:
an agent drives the real app in a recorded browser, the hub stores the recording as a proof
artifact, and a door verdict says whether the pull request would merge itself or needs Chief.
Nothing here merges anything. The pieces share this file's sandbox, hub-tool and volume machinery,
so they are written up beside it.

| Piece              | Where it lives                                                                     | What an operator sets up                                                                       |
| ------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Browser driver     | `server/modules/browserDriver/`, tools in `server/modules/claude/tools/browser.ts` | Attach the browser tools to an agent; the hub downloads the Playwright kit itself on first use |
| API drive          | `server/modules/apiDrive/`, tool in `server/modules/claude/tools/apiDrive.ts`      | Attach `api_drive` to an agent; nothing else                                                   |
| Proof frames       | `server/modules/artifacts/proof/`, tables from migration 153                       | The `proof_data` volume, mounted at `/proof-data`                                              |
| Repo-linked frames | `server/modules/artifacts/repoFrames.ts`, columns from migration 154               | Nothing                                                                                        |
| Door verdict       | `server/modules/doorVerdict/`, table from migration 156                            | The owner's GitHub token; a `feature-map.json` in each project's repository                    |
| Proof page         | `client/src/features/pulls/`, route `/projects/:projectId/pulls/:number`           | Nothing                                                                                        |

## The browser driver

The browser driver gives an agent a headless Chromium to drive the app it booted in its own sandbox,
and records the drive as video and screenshots. The hub runs the browser; the agent only calls
tools. A drive is one tab in a 1280 by 720 window.

### The tools

Eight hub tools in the catalog's Browser group, granted by attaching them on the agent's Tools tab
like the services tools (`attachedHubTools`, `shared/validation/Claude.ts`); each call checks the
grant again (`sessions/hubBrowser.ts`). Their descriptions in `claude/tools/browser.ts` are all the
agent is told.

| Tool                  | What it does                                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `browser_start_drive` | Opens the session's drive, or sets the pull request on the drive already open. Takes optional `prNumber` and `headSha`      |
| `browser_navigate`    | Opens an `http` or `https` URL on `localhost`, `127.0.0.1` or `[::1]`, waits for the page to settle, answers with its route |
| `browser_snapshot`    | Reads the page as its accessibility tree (read only). Text over 40,000 characters is cut with a marker                      |
| `browser_click`       | Clicks the one element with the given role and exactly the given accessible name                                            |
| `browser_type`        | Replaces the text of the one field with that role and name, optionally presses Enter                                        |
| `browser_screenshot`  | Takes a PNG and keeps it in the recording, numbered in order                                                                |
| `browser_run_script`  | Runs a step list in a fresh drive and stores the take as the proof; see "Scripted drive" below                              |
| `browser_end_drive`   | Ends the drive, stores the recording and answers with the proof artifact's id, the routes visited and the screenshot count  |

Every tool except `browser_end_drive` opens the session's drive when none is open, so no start call
is needed; `browser_end_drive` never opens one and answers "no drive is open" (not an error) when
there is none. `browser_click` and `browser_type` are refused, with the number found, when no
element or more than one has that role and name. A role is one of 23 (`browserDriver/roles.ts`:
`button`, `link`, `textbox`, `checkbox`, `heading`, `dialog` and so on). A new tab a page opens is
closed at once, service workers are blocked and downloads are refused.

### Limits

All are constants in `browserDriver/limits.ts`; none is an environment variable.

| Limit                                   | Value                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Drives at once, hub-wide                | 4; one per session                                                                                            |
| A drive ends after no browser call for  | 10 minutes                                                                                                    |
| A drive ends this long after it began   | 30 minutes                                                                                                    |
| Screenshots per drive                   | 40, each at most 10 MB, 80 MB in all                                                                          |
| Screenshot returned to the agent inline | at most 2 MiB; a larger one is stored and not returned                                                        |
| Video stored                            | at most 50 MB; over that only the screenshots are kept                                                        |
| A page load / a click or type           | 20 seconds / 10 seconds                                                                                       |
| Settling after an action                | the route unchanged for 300 ms, at most 10 seconds, then the page's DOM quiet for 250 ms, at most 1.5 seconds |
| Browser start                           | 20 seconds to answer on DevTools                                                                              |
| First-use kit download                  | a call waits 60 seconds, then is refused with "try again in a minute"                                         |

### Scripted drive

`browser_run_script` takes `steps` (1 to 50), optional `prNumber` and `headSha`, `latencyMs` (0 to
2000, default none) and `dwellMs` (0 to 3000, default 500). A step is `go {url}`, `click {target}`,
`type {target, text, submit?}`, `select {target, option}`, `press {key}` or `expect {target}`; a
target is one of `{role, name}`, `{label}` or `{text}`, all exact. The first step must be `go`.
The call replaces the session's open drive (its recording is discarded), runs the steps in a fresh
one and ends it, so a take holds one run. The video is a `page.screencast` that starts after the
first `go` has rendered, with Playwright's animated pointer; keys are typed 70 ms apart; each step
waits for the screen to settle (`browserDriver/settle.ts`), never for the network. `latencyMs`
slows every request through the browser's network emulation and exists only for a script that
shows a loading state on purpose; `dwellMs` is a viewing pause, not network time.

A failed step stops the run and answers with the step number, the step as written, the reason, the
routes visited, a snapshot and a PNG. Nothing is stored: the drive ends `failed` (`scriptFailed`),
which `door verdict` does not count, so the pull request has no proof from it; a clean rerun does.

A drive ends on `browser_end_drive`, the idle or 30-minute limit, the end of the session's run
(`runEnded`), a browser crash, or the hub stopping (SIGINT or SIGTERM end every drive,
`hubStopping`). The hub then stores the recording; the agent has nothing to stop or save. The next
browser call of that session (other than `browser_end_drive`) is told in a note that its earlier drive ended and what became of its
recording. A pull request is optional and belongs to the session's project; once a drive has one it
cannot be changed, and a session with no project is refused one.

### Where the browser runs and what it can reach

The browser is Chromium headless shell from the Playwright toolchain kit (`docs/toolchains.md`,
"Playwright"), with the kit's own ffmpeg for video. On the first drive the hub installs the newest
version in `RELEASES` (`toolchains/definitions/playwright.ts`) through the toolchain installer,
about 135 MB once, whatever any project has picked; a failed or still-running download refuses the
call with a message and the next call tries again. The image carries the shared libraries the
browser needs (Dockerfile).

The browser runs in a bubblewrap sandbox of its own, built from the same `sandboxArgs` as an
agent's (`browserLaunch.ts`): every namespace unshared, no interface but loopback, all capabilities
dropped, the root read-only, an empty working directory, a fresh home and `/tmp` per drive that are
deleted when the drive ends, the kit's browser and fonts bound read-only, and only `PATH`, `HOME`,
`TMPDIR` and `FONTCONFIG_FILE` in its environment. Chromium runs with `--no-sandbox` (its own
sandbox cannot start inside this one) and with WebRTC limited to proxied traffic.

Its only way out is a proxy in the hub (`browserDriver/proxy.ts`) over a unix socket bound into the
sandbox, and that proxy is not the agent's egress proxy: it accepts a request only for `localhost`,
`127.0.0.1` or `[::1]` and answers 403 for any other host, so the browser reaches the internet
nowhere. For an allowed host it asks the hub to dial the port inside the agent's sandbox through the
agent's reach socket (`/tmp/.hub-reach.sock`, served by the relay in `sandbox/relay.ts`, which the
agent's launch starts with `--reach`); the relay connects to `127.0.0.1:<port>` in the agent's
own network and nothing else. So a drive sees the app the agent started in its sandbox, and only
while that session's run is live: with no live run the proxy answers 502 "no live sandbox run".
`browser_navigate` checks the URL too, before the browser sees it.

The hub drives the browser over DevTools (port 9222 inside the browser's sandbox), reached by dialling
the browser sandbox's reach socket through a loopback forwarder in the hub
(`cdpForwarder.ts`). When the browser fails to start, the refusal carries a diagnosis: the sandbox's
state, its processes and listening ports, the DevTools dials tried and the browser's last output.

### What is stored

Each drive has a row in `browserDrives` (migration 155): session, project, pull request and head
SHA, status, end reason, the routes visited with their times, and the proof artifact. Status is
`open`, `finished`, `failed` (the browser could not start, nothing was stored, or the video was lost
or too large) or `abandoned` (the hub restarted while it was open; set at the next start, which also
clears the drives' scratch folder under the hub's temp directory). A route is logged when the main
frame navigates to an `http` or `https` page, as path, query and hash; a repeat of the last route is
not logged. No retention pass touches these rows. The door verdict reads them (below).

The recording is stored as a proof artifact (next section): one video frame, "Video of the drive",
then the screenshots as "1. label", "2. label", in order. With a pull request it is titled
`Proof: PR #<n>`, otherwise `Browser drive`. A drive that recorded neither video nor screenshot
stores nothing and says so.

## The API drive

The API drive is the backend counterpart of the browser driver: an agent sends HTTP requests to the
app it booted in its own sandbox and the hub records each exchange as a proof artifact that shows as
a one-screen scoreboard. The agent writes the status each request must be answered with before it
sees an answer; the hub marks the line `pass` when the answered status equals it, `fail` when it
differs and `error` when nothing answered. Nothing the agent writes after the call changes a mark.

### The tool

One hub tool, `api_drive`, in the catalog's Browser group, granted by attaching it on the agent's
Tools tab (`attachedHubTools`); each call checks the grant again (`sessions/hubApiDrive.ts`).

| Input                 | Meaning                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `port`                | The port the app listens on inside the sandbox                                                |
| `requests`            | 1 to 50, run in order: `caption`, `method`, `path`, `headers`, `body`, `expectedStatus`       |
| `prNumber`, `headSha` | Optional; link the proof to a pull request of the session's project like a browser drive does |
| `title`               | Optional; `API drive`, or `Proof: PR #<n>` with a pull request                                |

The answer is the scoreboard as text (one line per request) and the proof artifact's id.
A request outside the limits, a header the hub sets itself (`Host`, `Connection`, `Content-Length`,
`Transfer-Encoding`, `Upgrade` and similar), a `path` that is not one `/` followed by printable
ASCII, a first request that cannot connect, a session with no live run and a second call while one
runs are refused with a message and store nothing. A later request that gets no answer is an
`error` line that counts as a fail.

### What it can reach

The hub dials `127.0.0.1:<port>` in the agent's sandbox through the agent's reach socket, the path
the browser driver uses (`browserDriver/reach.ts`); the destination is that socket, never anything in
the request. The input takes a path, never a URL or host, `Host` is set by the hub, and a redirect
is recorded, not followed. The tool therefore cannot reach the hub's network or any other host.
The hub speaks HTTP/1.1 over the socket itself (`apiDrive/rawHttp.ts`) because Bun's `node:http`
ignores a custom connection.

### Limits and redaction

Constants in `apiDrive/limits.ts`; none is an environment variable.

| Limit                          | Value                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------ |
| Requests per call              | 50; one call at a time per session                                             |
| Caption / path / header values | 150 / 2,000 / 500 characters; at most 20 headers                               |
| Request body                   | 100 KB                                                                         |
| Response read                  | 1 MB, then the body is flagged cut; a head over 16 KB is an error              |
| Recorded body                  | 16,384 characters of a request, 32,768 of a response                           |
| One request / the whole call   | 15 seconds / 120 seconds; the rest are recorded as not run                     |
| Stored record                  | 4 MiB; over that the recorded bodies are cut smaller, not the requests re-sent |

Before anything is stored or returned, header values and JSON fields whose name looks secret
(`authorization`, `cookie`, `token`, `password`, `api key` and the like) and query values with such
a name become `[redacted]`. A secret value sent in such a place and echoed anywhere in any later or
earlier answer is masked too, and every string passes the owner's saved secret values
(`secrets/userRedactor.ts`). A secret in free text that is neither a JSON field nor echoed is not
recognised.

### What is stored

One proof artifact (`recordProof`) with one frame of kind `api-exchanges`: JSON of the shape
`ApiExchangesSchema` in `shared/validation/ApiExchanges.ts` (port, summary counts, and per request
the caption, expected and answered status, outcome, duration, the request and the response with
headers and bodies). The frame is hub-only like `video` and `screenshot`: no agent tool can create,
change or remove it, and `artifact_read` shows an agent the scoreboard text. Its pull request and
head SHA linkage and retention are those of the browser driver's proofs. The client renders the
scoreboard, one line per request that opens to the full exchange.

## Proof artifacts and their frames

A proof artifact is an ordinary artifact whose frames are of kind `video`, `screenshot` or `api-exchanges`. Only the
hub writes them (`recordProof`, from the drive's end): no agent tool or route can create, change or
remove one, and `artifact_update` refuses a video or screenshot frame. A frame's `content` is the id
of its media file.

`artifact_read` shows an agent each screenshot as an MCP `image` block after its header line (at
most 2 MB per image and 8 MB per read, in tab order). A screenshot left out is named under `NOT SHOWN`
with the reason, so a reader reports it unchecked. A video cannot be shown to a model: its line says
so, and the answer carries the route log of the browser drive that recorded the artifact
(`browserDrives.routes`). Media is read only through the caller's own user.

| Frame kind      | Types accepted                          | Largest |
| --------------- | --------------------------------------- | ------- |
| `video`         | `video/mp4`, `video/webm`               | 50 MB   |
| `screenshot`    | `image/png`, `image/jpeg`, `image/webp` | 10 MB   |
| `api-exchanges` | `application/json`                      | 4 MiB   |

An artifact holds at most 50 frames and a frame cannot be empty. The artifact's detail carries a
`proof` object (session, time recorded, pull request number, head SHA, and when the pull request
closed); it is null for an artifact an agent made. The tables are `artifactProofs` and
`artifactProofMedia` (migration 153).

### The `proof_data` volume

The files live outside the database, in the `proof_data` volume mounted at `/proof-data` in the
`server` service (`compose.yml`; the Dockerfile creates the folder owned by `bun`). `PROOF_DATA_ROOT`
moves it; it must be an absolute path other than `/`. Files go in `media/<media id>`; a file is
written to `tmp/` first and moved into place after the database commit, and a failed move deletes
the artifact again. The volume is not in any agent's sandbox. Back it up with the rest of the
volumes if proofs matter; losing it leaves artifact rows whose media answers 404, which the viewer
shows as "no longer exists".

Media is served by the media listener (port 3201, not published; Caddy and the client's dev server
forward `/api/v1/media`) at `GET /api/v1/media/proof/:mediaId`: signed-in owner only (another
user's file is a 404), Range requests supported, `nosniff` and a sandboxing content-security-policy,
cached privately for a year since a file never changes.

### Retention

- **Newer head replaces older.** A proof recorded for a pull request at one head SHA deletes the
  same user's earlier proofs of that pull request at other heads, rows and files, in the same
  transaction. Proofs at the same head all stay. A proof needs a project, a pull request number and
  a head SHA to replace anything.
- **After the pull request closes.** An hourly pass (`startProofCleanup`, first run at start) asks
  GitHub with the owner's token which of the proofs' pull requests are closed, records the close
  time, and deletes each proof 30 days after it (`PROOF_RETENTION_DAYS`). A pull request GitHub
  cannot be asked about (no token, an error) is skipped and logged, and tried again next hour.
- **No pull request.** A proof with no pull request or project is deleted 30 days after it was
  recorded.
- **Stray files.** The same pass removes any file in `media/` that no row names, and any file in
  `tmp/` older than an hour. So deleting an artifact leaves its files until the next pass.

## Repo-linked frames

A repo frame (`kind: "repo"`) shows one file of a project's repository, read when the frame is
opened rather than copied into the artifact. Agents make one with `artifact_create` or
`artifact_update` giving `repo`: `projectId`, `path` from the repository root, and an optional
`ref`, and no content. The link is stored in `artifactFrameRevisions` (`repoProjectId`, `repoPath`,
`repoRef`; migration 154).

- A `ref` is a branch, tag or commit SHA (at most 200 characters). Left out, the frame follows the
  project's default branch, so a new commit shows with no change to the artifact. The hub reads only
  what its own repository holds: a GitHub project's branches are as of the hub's last fetch.
- The file must be a regular UTF-8 text file of at most 2 MB: a folder, submodule, symlink (not
  followed), binary or oversize file is not shown. Nothing is written when the frame is made unless
  the file reads, so a path or ref that names nothing is refused then.
- Later, when the file moves or goes, the owner sees a note with the path, ref and (where the ref
  resolved) the commit, in place of the file. The same applies when the project has no readable
  repository on the hub's layout, or has been deleted: the link's project id is cleared (the key is
  `ON DELETE SET NULL`) and the frame stays so its marks are kept.
- Every version of the artifact shows the file as read now, not as it was when that version was
  made. `artifact_update` can repoint a repo frame (each of `projectId`, `path`, `ref` left out
  keeps its value; `ref: null` returns to the default branch) and cannot give it content or edits.
- The viewer renders by the path's extension: Markdown for `.md` and `.markdown`, a page for `.html`
  and `.htm`, plain text for the rest, under a strip naming project, path, ref and commit.

## The door verdict

The door verdict is the hub's answer to "would this pull request merge itself?". It is computed per
pull request per head commit, stored, and shown on the proof page. The verdict module merges
nothing: it reads GitHub with GET only and the hub's repository read-only
(`doorVerdict/noMerge.test.ts` holds the module to that). The release sweep acts on it.

### Front-end proof holds a merge

A pull request that touches a front-end path is not merged, under "Never ask me" or the gated
setting, until every such path was driven at its head. A _front-end path_ is a changed path (a
rename's old path too) that matches `paths` of an entry in the base branch's `feature-map.json`; the
entry is driven when a finished drive of that head visited one of its routes. A changed file in no
entry is not front-end and never holds a merge; the proof page still lists it.

- The gate applies only where `verification.json` maps `ui-proof` to a check. `waived`, `na` or no
  manifest means no proof hold.
- With `ui-proof` a check, a feature map that is missing or unreadable holds the merge.
- Gated: the stored verdict is `noProof` with an `undrivenEntry` reason. "Never ask me": the sweep
  reads the drives afresh at the head and holds with the same reasons.
- `pr_read` shows the reason in its "Auto-merge: the hub is holding this pull request" line.
- A drive that finishes later is picked up by the next sweep pass (every 2 minutes): a stored
  `noProof` verdict that waits for a drive is recomputed once a finished drive at its head ended
  after it was computed.

### The three verdicts

| Verdict          | Meaning                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `needsChief`     | A changed file or a label is a one-way door, or the list of changed files could not be read whole. Decided first: nothing else can override it |
| `wouldAutoMerge` | CI is green and every feature-map entry a changed file touches has a route a finished drive of this head visited                               |
| `noProof`        | Everything else. The reasons name what is missing                                                                                              |

CI is green when at least one check passed, none failed or is pending, and no workflow run on the
head is unfinished. Each reason has a kind (`door`, `diff`, `ci`, `map`, `undrivenEntry`,
`unmappedFile`, kept for rows stored before it stopped being a reason), text and the files, labels or entry ids it is about.

**One-way doors** are defined only in `doorVerdict/doors.ts`: `migrations`, `money`, `auth`,
`permissions`, `infra`, `deletions` and `explicit`. A door matches by path glob, by whole word of
the path (split at non-alphanumerics and camelCase, plurals ignored, so `payments/` matches
`payment` and `authors.md` does not match `auth`), or by a pull request label compared whole and
case-insensitively; the labels `one-way-door` and `needs-chief` always open the `explicit` door. A
rename counts by both its old and new path. A removed file counts as a deletion only when it is on a
door path or is data (seed, fixture, backup, dump, or a `.sql`, `.csv`, `.db` and similar file), or
the pull request carries the `deletion` or `breaking-change` label. Read the file for the full
lists; this paragraph is the shape.

### `feature-map.json`

The feature map says which source files belong to which user-facing feature and which app routes
show it. It is `feature-map.json` at the root of the project's repository, read at the pull
request's head commit from the hub's repository (the hub fetches once when the commit is not there
yet). It is either a list of entries or `{ "entries": [...] }`:

```json
{
  "entries": [
    {
      "id": "streaks",
      "title": "Daily streaks",
      "routes": ["/streaks", "/streaks/:day"],
      "paths": ["src/features/streaks/**", "server/streaks/*.ts"]
    }
  ]
}
```

- `id`: non-empty, unique in the file. `title`: text.
- `paths`: globs of source files, Bun glob syntax, case-sensitive, relative to the repository root.
  An entry is _touched_ when a changed file (or a rename's old path) matches one.
- `routes`: app route patterns, each starting with `/`. A `:param` segment matches any one
  non-empty segment. The query, hash and a trailing slash are ignored on both sides. An entry is
  _driven_ when a finished drive visited a matching route.
- Every touched entry must be driven: a touched entry no drive reached is an `undrivenEntry`
  reason. A changed file in no entry is not front-end and gives no reason.
- A missing map, an unparsable one (not JSON, wrong shape, a duplicate id) or one the hub cannot read
  (the commit is not in the hub's repository, over the read cap) gives `noProof` with a `map` reason
  naming the problem. This repository's `feature-map.json` is generated by
  `tools/generate-feature-map.mjs` (the `feature-map-fresh` check keeps it current).

Which drives count: those of the same user and project with the pull request number and whose
recorded head SHA is a prefix of the head commit, ended, with status `finished` and kind `script`.
`failed` and `abandoned` drives, and `manual` ones, are listed with the verdict and never count.
So a drive that proves a head must be one `browser_run_script` call giving `prNumber` and
`headSha`, the head as `pr_read` shows it.

Every drive has a `kind` (`browserDrives.kind`, migration 183), set when it opens: `script` for a
`browser_run_script` drive, `manual` for the per-action tools, which stay for exploring a page.
Drives stored before the column were backfilled: `script` where the end reason is
`scriptFinished`, else `manual`. The door verdict view carries `kind` on each drive (a stored
verdict from before the column reads as `manual`), and the proof page shows it beside the status.

### Routes

Both are `GET`, signed in, for the owner's own project only; a project that is not the owner's, has
no GitHub repository, or a pull request GitHub does not have answers 404.

| Route                                                | Answer                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `/api/v1/projects/:id/pulls/:prNumber/door-verdict`  | Computes the verdict for the head GitHub has now, stores it and answers it |
| `/api/v1/projects/:id/pulls/:prNumber/door-verdicts` | Every stored head, newest computed first; reads the database only          |

Computing reads, with the owner's GitHub token, the pull request, its changed files and labels, and
CI; and from the hub's repository the feature map. It reads the pull request again at the end:
if the head moved meanwhile it answers 409 and stores nothing. A GitHub or token failure answers 502. Asking again for the same head recomputes and replaces that head's row (CI and drives change
under one commit); a new push is a new row and leaves older heads as they were. The row is in
`prDoorVerdicts` (migration 156, one row per project, pull request and head SHA; it keeps the first
500 changed paths) and is deleted only with its project or user. The answer (`DoorVerdictView`,
`shared/validation/DoorVerdict.ts`) also carries what was read: the title, the CI checks, every
touched entry with its changed-file count and the drives that visited it, and the drives.

### The pull request lists

`GET /api/v1/projects/:id/pulls` (`ProjectPulls`) and `GET /api/v1/sessions/:id/pulls`
(`SessionPulls`, the session's tree and hand-off chain) read the stored `githubPulls` rows and make
no GitHub call (`shared/validation/PullList.ts`, `SessionPulls.ts`). The same fields ride in the
`pull` of `rowUpdated` kind `pull`, pushed whenever one of them changes. Each row carries:

| Field             | Meaning                                                                                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proof`           | `{ driven, total }`: the feature-map entries the PR touches and how many a finished scripted drive visited, as `pr_proof` counts them, read from the verdict stored for this head; `null` when it touches none or no verdict is stored for this head yet |
| `holdReason`      | Why the auto-merge sweep holds this head (`githubPullHolds`, written by the sweep, cleared when the hold ends or the head moves); `null` when none                                                                                                       |
| `ci.failedChecks` | Names of the failing checks at the head, stored with the CI counts                                                                                                                                                                                       |
| `openedBy`        | Name of the agent whose session opened it with `pr_create`; `null` when no hub session did. Session rows also keep `openedByAgent`                                                                                                                       |

`ProjectPulls` and each `SessionPulls.projects[]` carry `syncedAt` (last good sync, `null` before the
first) and `syncFailing` (the last sync attempt for the project failed, `githubPullSyncFailures`;
a good sync clears it). `GET /sessions/:id/pulls` lists the open, draft and merged pull requests the
session tree opened; closed-unmerged ones are left out.

### The dry run

`scripts/door-dry-run.ts` computes verdicts for a user's recent pull requests and prints a markdown
table of project, pull request, state, head, verdict and reason, plus counts:

```
bun scripts/door-dry-run.ts --user <userId> [--project <id> …] [--per-project 10] [--pr <projectId>/<number> …]
```

It uses the database the server environment names, so run it where the server runs. It writes only
verdict rows and refuses any GitHub request but GET; it ends by printing the request counts per
method (`merges: 0`). Not run for this document.

### The proof page

`/projects/:projectId/pulls/:number` in the client shows the stored verdict for a pull request: the
verdict and reasons, the touched feature-map entries and which drives visited them, the CI checks,
and a player for each drive's video and screenshots, with the routes visited. `?head=<sha prefix>`
shows an older stored head; otherwise the newest is shown, and the page says when it is not the
newest. The page asks the hub to compute a verdict only when none is stored for the pull request,
so to refresh a stored one call the `door-verdict` route. Layout decisions are in
`docs/design/ui-standards.md`.
