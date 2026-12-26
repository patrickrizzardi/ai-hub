CREATE ROLE dbmcp_ro LOGIN PASSWORD 'REPLACE_WITH_RO_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 4;
ALTER ROLE dbmcp_ro SET statement_timeout = '60s';
ALTER ROLE dbmcp_ro SET lock_timeout = '3s';
ALTER ROLE dbmcp_ro SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE dbmcp_ro SET default_transaction_read_only = on;
GRANT pg_read_all_data TO dbmcp_ro;

CREATE ROLE dbmcp_killer LOGIN PASSWORD 'REPLACE_WITH_KILLER_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 1;
GRANT pg_signal_backend, pg_read_all_stats TO dbmcp_killer;

SELECT rolname, rolconnlimit, rolconfig FROM pg_roles WHERE rolname IN ('dbmcp_ro', 'dbmcp_killer') ORDER BY rolname;
