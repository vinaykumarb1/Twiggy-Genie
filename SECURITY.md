# Security

## Enforced in server code
| Control | How |
|---|---|
| Diet, allergens | Checked on add, preview and place. Unknown data blocks the dish |
| Budget | Lower of profile and order budget. Later calls cannot raise the order budget |
| Closed restaurant, invalid item | Rejected |
| Ownership | User comes from the token only. Missing and foreign orders look the same |
| Confirmation | 256-bit random, stored hashed, 5 minutes, bound to user, cart, prices and address |
| Replay, races | Claimed by compare-and-set inside the order transaction |
| Over ₹2,000 | Needs `acknowledgeHighValue` |
| Input | Strict Zod schemas, 32 kB body limit |
| Passwords, tokens | scrypt with salt; only token hashes stored |
| Rate limits | Per IP for all requests and auth, per user for API and chat |
| Origin, headers | `/mcp` rejects unlisted origins; the web app sends a content security policy |

## Prompt injection
Catalogue descriptions are not imported. Names still reach the model. The defence does not depend on the model
obeying: it has no place or cancel tool, never sees confirmation IDs, and every rule is re-checked by the server.
An injected model could still change the cart, which the user sees before ordering.

## What this does not protect against
- An external MCP client holds `place_order`; the server cannot prove a human approved. The high-value flag is also set by that client.
- A token in localStorage is readable by any script injected into the page.
- No email verification, password reset or account lockout.
- Rate limits reset on restart and are not shared between instances.
- Allergen checks are only as good as the dataset.
