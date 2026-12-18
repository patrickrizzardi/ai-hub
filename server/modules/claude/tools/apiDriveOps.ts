import type * as v from 'valibot';
import type { ApiDriveInputSchema } from '../../apiDrive';

export interface ApiDriveAnswer {
  scoreboard: string;
  artifactId: string | null;
  link: string | null;
  problem: string | null;
}

export interface ApiDriveOps {
  apiDrive: (input: v.InferInput<typeof ApiDriveInputSchema>) => Promise<ApiDriveAnswer>;
}
