import { refuseDuringRehearsal } from './rehearsal-guards';

/*
 * rollback.ts imports this first, so loading the rollback runner inside a migration rehearsal
 * throws before the models connect to anything (rehearsal-guards.ts, REHEARSAL_MARKER).
 */
refuseDuringRehearsal('load the rollback runner');
