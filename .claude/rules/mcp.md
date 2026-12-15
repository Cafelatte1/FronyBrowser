---
paths:
  - "backend/api/src/mcp/**"
  - "backend/api/guide.md"
  - "backend/api/src/handlers/**"
  - "backend/core/src/contract.ts"
  - "backend/test/integration/mcp.test.ts"
  - "backend/test/helpers/mcp-client.ts"
  - "backend/test/unit/api/handlers.test.ts"
---
# What agents read: tools, help and errors
- The MCP tools are `help`, `session_begin`, `session_list`, `session_status`, `page_switch`, `session_end`, `page_tree`, `page_image`, `open_url`, `fill_field`, `click_element`, `select_option`, `scroll_to_element`, `wait_for_element`, `vault_list`, `stored_login_clear`; FronyPlatform's catalog copies them by hand, so a rename is sent to the FronyClaude session (ABR-040)
- Tool names say what they return or do (`page_tree`, `page_image`, `click_element`); handlers, audit events and intents keep the short internal names (`click`, `fill`, `SafeSnapshot`) (FWL-060, ABR-040)
- Everything an agent reads is English and names no service, site or PG (FWL-039, ABR-041)
- The instructions stay within 512 characters and point to `help`, which returns `backend/api/guide.md` whole as one Markdown text block through the scrubber (ABR-039)
- Every working tool's description opens "Use it" with the words a person would type, stays under 2KB and repeats what the agent needs at that call; `help`'s names exactly `session_begin`, `open_url`, `page_tree`, `click_element` and `fill_field` and no domain word (ABR-031, ABR-040, ABR-041)
- Every error carries a code, whether to retry, and `next` — the tool to call again, or to tell the user and stop (ABR-039)
