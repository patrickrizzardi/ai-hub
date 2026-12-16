import { z } from 'zod';
import type { HubToolName } from '../../../../shared/validation/Claude';
import { HUB_SERVER_NAME, hubToolsToMeasure } from '../tools';
import type { HubToolLimits } from '../tools/settings';

/*
 * The granted hub tools as text: for each, the name the CLI knows it by, its description and its
 * input schema as JSON, the three things a run's tool list carries for it (and the context
 * breakdown measures, contextConstants.ts measureHubTools). They are the definitions a run is
 * served (tools/index.ts, through hubToolsToMeasure, whose handlers only refuse), so the text
 * follows a change to a tool or to the limits a description names. The schema is converted the way
 * the SDK's MCP server converts it for the CLI (zod to JSON Schema, draft 7, input side).
 *
 * Kept once per process for each set of names and descriptions, like the measured counts: the
 * agent list builds a breakdown for every agent and has no use for the text.
 */

const cache = new Map<string, string>();
const byGrantedTools = new Map<string, string>();

export const hubToolsText = (granted: Array<HubToolName>, limits: HubToolLimits): string => {
  const grantedKey = JSON.stringify([granted, limits]);
  const keptForGranted = byGrantedTools.get(grantedKey);
  if (keptForGranted !== undefined) return keptForGranted;
  const text = textOfDefinitions(granted, limits);
  byGrantedTools.set(grantedKey, text);
  return text;
};

const textOfDefinitions = (granted: Array<HubToolName>, limits: HubToolLimits): string => {
  const definitions = hubToolsToMeasure(granted, limits).tools;
  const key = JSON.stringify(definitions.map(({ name, description }) => [name, description]));
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const text = definitions
    .map(({ name, description, inputSchema }) =>
      [
        `mcp__${HUB_SERVER_NAME}__${name}`,
        description,
        `Input schema: ${JSON.stringify(
          // the SDK types a tool's shape as zod 3 or 4; the hub's tools are written in 4
          z.toJSONSchema(z.object(inputSchema as z.ZodRawShape), {
            target: 'draft-7',
            io: 'input',
          }),
          null,
          2,
        )}`,
      ].join('\n'),
    )
    .join('\n\n');
  cache.set(key, text);
  return text;
};
