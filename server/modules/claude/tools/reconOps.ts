import type { ReconRequest } from '../../recon/recon';

/*
 * The op behind the recon tool (recon/recon.ts), part of HubOps (contract.ts).
 */
export interface ReconOps {
  // reads the requests from the default branch's tip in the hub's repository of the caller's
  // project (or of `projectId`, one attached to the caller) and answers the text with its citations
  recon: (request: {
    projectId?: number | undefined;
    requests: Array<ReconRequest>;
  }) => Promise<string>;
}
