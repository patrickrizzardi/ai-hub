## Transport and state updates

- REST: create, read, update and delete for rules, runbooks and agents.
- Websockets: live session events and server-initiated updates only.
- Own writes: a save returns the full row, and the client swaps it into its state with no refetch.
- Later server changes: anything that finishes after the response, such as token counts measured seconds after a save, arrives as a "row updated" websocket message carrying the fresh row.
- Source of truth: the client reloads over GET on page load and after every reconnect, so a missed message never leaves it stale.
