# Architecture

    Browser ── REST / SSE ──┐
    MCP client ── /mcp ─────┼─> Express ─> domain (rules, cart, orders) ─> Store ─> MongoDB
    Genie agent ── MCP ─────┘      ├─> agent ─> Gemini
                                   └─> recommendations ─> Open-Meteo

| Path | Contents |
|---|---|
| `src/domain` | Types, safety policy, commerce operations, order lifecycle |
| `src/domain/groups.ts` | Persisted shared carts, member permissions and confirmed group checkout |
| `src/domain/recommendations.ts` | Profile-safe catalogue ranking and server-side current-weather lookup |
| `src/store` | Store interface, MongoDB and in-memory implementations |
| `src/mcp.ts` | Eight MCP tools over the domain |
| `src/agent` | Gemini stream handling and the tool loop |
| `src/app.ts`, `src/auth.ts` | HTTP, authentication, rate limits |
| `src/importer.ts`, `src/evaluate.ts` | Dataset import and evaluation |
| `web/` | React and Vite app |

## Decisions
- **One rule layer.** REST, MCP and the agent share `domain/`, so a safety rule exists once.
- **The agent is an MCP client** of the same server, in process. It is not given `place_order` or `cancel_order`.
  The user's Place order button calls REST, which runs the same domain function as the `place_order` tool.
- **Stateless MCP.** A server is created per request, bound to the token's user.
- **Stateless model calls** (`store: false`). History, including thought signatures, is stored by us and trimmed to 12 turns.
- **Transactions** for cart changes and order placement, hence the replica set.
- **Order status is computed** from the placement time: accepted at 30 s, preparing at 90 s, out for delivery
  at 5 min, delivered at 10 min. The web app polls every 5 s.
- **Money is integer paise.**
- **Search is in memory**, which suits about 3,000 dishes but not a much larger catalogue.
- **Groups are isolated by membership.** Each invitation is a random secret stored as a hash, and each member can change only their own contribution. Every participant's profile rules are checked again at checkout; only the owner can use the confirmation.
- **Shared-cart updates poll MongoDB** every 3 seconds in the web app. No socket server or process-local group state is required.
- **Weather is server-side and factual.** Open-Meteo current conditions and geocoding are optional context; a provider failure is returned explicitly and does not become fabricated weather data.
- **Voice stays in the browser.** Speech recognition and speech synthesis use Web Speech APIs when supported; text remains the fallback.
