# API

All `/api` routes except signup, login and evaluation-token creation need `Authorization: Bearer <token>`. Errors are `{code, message}`. Money is paise.

| Method and path | Body | Result |
|---|---|---|
| POST `/api/auth/signup`, `/login` | `email`, `password` (10+ chars) | `token`, `userId` |
| POST `/api/eval/token` | `diet` (`veg`, `jain`, `eggetarian`, `nonveg`), `allergens`, `city`, `budget` (rupees) | `token` for a fresh user |
| POST `/api/auth/logout` | | revokes the token |
| GET, PUT `/api/profile` | `diet` (`none`, `vegetarian`, `veg`, `vegan`, `jain`, `eggetarian`, `nonveg`), `allergens, city, address, defaultBudgetPaise, location` | profile |
| GET `/api/recommendations?city=...&timezone=...` | | time/weather/past-order-ranked dishes from the real open catalogue; `weather` and `weatherError` report actual provider status |
| POST `/api/search` | `query, city, cuisine, vegetarianOnly, jainOnly, excludeAllergens, maxPricePaise, minSpiceLevel, minRating, maxEtaMinutes, includeClosed, limit` (all optional) | restaurants with dishes and per-dish ETA |
| GET `/api/restaurants/:id/menu` | | restaurant, dishes, blocked reasons |
| GET `/api/cart` | | cart |
| POST `/api/cart` | `mode` (add, set, remove, clear), `dishId, quantity, budgetPaise, excludeAllergens, vegetarianOnly, jainOnly` | cart grouped by restaurant |
| POST `/api/orders/preview` | | grouped preview with one `confirmationId`, `expiresAt` |
| POST `/api/orders` | `confirmationId, acknowledgeHighValue` | `{orders: [...], totalPaise}`; one order per restaurant |
| GET `/api/orders`, `/api/orders/:id` | | orders |
| POST `/api/orders/:id/cancel` | | order |
| POST `/api/groups` | `displayName`, optional `title` | new shared cart and one-time `inviteCode` |
| POST `/api/groups/join` | `inviteCode, displayName` | join an open group |
| GET `/api/groups` | | groups the caller belongs to |
| GET `/api/groups/:id` | | shared cart; caller must be a member |
| POST `/api/groups/:id/invite` | `{}` | rotates the owner's invitation code and invalidates the previous one |
| POST `/api/groups/:id/items` | `mode` (`add`, `set`, `remove`), `dishId`, optional `quantity` | updates only the caller's contribution; checks that member's profile |
| POST `/api/groups/:id/preview` | `{}` | owner-only group preview and expiring confirmation |
| POST `/api/groups/:id/orders` | `confirmationId, acknowledgeHighValue` | owner-only atomic checkout; one order per restaurant |
| POST `/api/chat` | `message, conversationId` | server-sent events |
| GET `/api/conversations`, `/:id` | | history |

## Test token

The evaluation contract creates a fresh user on every call. `budget` is in rupees and is stored internally in paise:

    curl -X POST http://localhost:3000/api/eval/token -H 'content-type: application/json' \
      -d '{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}'

The returned bearer `token` is usable immediately against `/api` and `/mcp`. Evaluation users have no delivery address; set one through `PUT /api/profile` before previewing an order.

## MCP
Endpoint: `POST /mcp` (Streamable HTTP, stateless). Header: `Authorization: Bearer <token>`.

    npx @modelcontextprotocol/inspector

Choose Streamable HTTP, enter `http://localhost:3000/mcp` and add the header. If refused with `BAD_ORIGIN`,
add the Inspector's origin to `ALLOWED_ORIGINS`.

| Tool | Arguments |
|---|---|
| `search_restaurants` | as `/api/search` |
| `get_menu` | `restaurantId` |
| `add_to_cart` | as POST `/api/cart` |
| `view_cart`, `preview_order` | none |
| `place_order` | `confirmationId, acknowledgeHighValue` |
| `track_order`, `cancel_order` | `orderId` |

Unknown arguments are rejected. Business refusals come back as tool results with `isError: true`.
Items from different restaurants share one cart and confirmation, then become separate orders when placed.

## Group ordering and recommendations

Group invitation codes are high-entropy, stored only as hashes and expire with the group after 24 hours. Group APIs require login and membership; users can change only their own lines. Diet, allergen, availability, restaurant-open and per-member budget checks run on each cart change and again at checkout. Only the owner can preview/place the group order, and checkout still requires the unexpired confirmation. Groups support up to 20 members and 200 contribution lines. The web app refreshes an open group every 3 seconds.

The recommendations endpoint uses the supplied profile city or an optional `city` override and the browser's IANA `timezone`. It fetches current conditions from Open-Meteo on the backend (geocoding when no matching saved coordinates exist), and ranks actual available dishes by time of day, weather suitability, past orders and profile constraints. Open-Meteo is a live network dependency; when it is unavailable, the response includes `weather: null` and a user-readable `weatherError`, while time-based recommendations remain available. No weather API key is needed.

Voice input and speech playback run in the browser via Web Speech APIs. They require a supported browser and microphone permission; typed chat remains available as the fallback.
