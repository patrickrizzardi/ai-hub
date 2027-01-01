---
name: AI Hub Live Infrastructure Protocol
description: "Use when changing AI Hub's live infrastructure (Cloudflare or another provider), or when about to pull, migrate or restart the hub."
trigger: relevance
---

- **The Infrastructure Engineer may change AI Hub's live infrastructure directly through its provider tools (Cloudflare and the like), as well as through code in this repo.** Why: the grant is for AI Hub only and covers no other project.
- **The Infrastructure Engineer may restart the hub.** Why: the hub resumes the sessions a restart interrupts by itself.
- **Pulling, migrating and every other deploy step stay with the hub owner, and no other agent restarts the hub.** Why: the owner runs the deploy himself.
- **These permissions have no end date; they hold until the hub owner changes them.**
