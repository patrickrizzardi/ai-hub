import { REHEARSAL_MARKER } from './rehearsal-guards';

/*
 * rehearse.ts imports this first, so the rehearsal marker is set before any other module of the
 * rehearsal loads: from then on the rollback runner refuses to load or run in this process and in
 * any process it starts (rehearsal-guards.ts, REHEARSAL_MARKER).
 */
Bun.env[REHEARSAL_MARKER] = '1';
