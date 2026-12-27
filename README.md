# Twiggy Genie

Your cravings. Your AI. Your order. Food ordering by chat, with an MCP server.

Docs: [Architecture](ARCHITECTURE.md), [API and MCP](API_DOCUMENTATION.md), [Security](SECURITY.md), [Evaluation](EVALUATION.md).

## Product features
- Genie keeps conversation history, understands common Hinglish food, diet, allergen and rupee-budget wording, and uses the existing guarded catalogue tools. A human still confirms checkout.
- On supported browsers, Genie accepts editable English/Hindi speech transcripts and can read replies aloud; microphone permission and unsupported-browser cases have text fallbacks.
- Group orders use authenticated invitation links, MongoDB persistence, personal contributions and profile safety checks. The owner previews and places the shared order. Open carts sync by polling every 3 seconds; no Socket.IO dependency is required.
- Signed-in home recommendations use real open dishes in the selected city, the user's diet/allergens/budget, past orders, local time and current weather. Weather comes from the server-side Open-Meteo geocoding and current-conditions APIs; it needs network access but no API key. On provider failure the UI reports the error and shows time-based picks without claiming weather.
- The supplied catalogue does not contain dish photos, so the app does not attach misleading stock images to menu entries.

## Quick start (Docker)

Windows: double-click `start.bat`. Mac or Linux: `sh start.sh`. Or by hand:

    cp .env.example .env            # add GEMINI_API_KEY
    docker compose up --build       # http://localhost:3000

## Without Docker
Needs Node 22.24+ and MongoDB as a replica set (Atlas qualifies).

    npm install
    cp .env.example .env            # set MONGODB_URI and GEMINI_API_KEY
    npm run build && npm start

For local development against the Compose MongoDB, start its replica set first:

    docker compose up -d mongo
    npm run dev                     # http://localhost:3000
    npm run dev:web                 # http://localhost:5173

The MongoDB container is published locally at `127.0.0.1:27019` by default to avoid conflicting with an existing MongoDB on port 27017. The host URI uses `directConnection=true` because the replica set advertises its Docker-only hostname (`mongo`). The Compose app uses the internal `mongo:27017` URI automatically. Change `MONGO_HOST_PORT` and the URI port together if 27019 is occupied. If the backend uses a non-default port, set `TWIGGY_API_PROXY` to that URL for Vite; it defaults to `http://localhost:3000`. Tests: `npm test` (no database or key needed).
Against your MongoDB: `TEST_MONGODB_URI="mongodb://..." npm test` (temporary databases, dropped afterwards).

The evaluator can create a fresh bearer-token user with
`POST /api/eval/token` and `{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}`.
The budget is in rupees; the response is `{"token":"..."}`. Replace the example city and preferences with your test profile.

## Environment variables
| Name | Purpose | Default |
|---|---|---|
| `MONGODB_URI` | Database, replica set required; Compose sets its internal URI | `mongodb://localhost:27019/twiggy_genie?replicaSet=rs0&directConnection=true` |
| `MONGO_HOST_PORT` | Host port published for local MongoDB access | `27019` |
| `GEMINI_API_KEY` | Turns the Genie chat on | empty |
| `GEMINI_MODEL` | Model ID | `gemini-3.5-flash-lite` |
| `PORT` | HTTP port | 3000 |
| `ALLOWED_ORIGINS` | Extra browser origins allowed to call `/mcp`, comma separated | none |
| `TRUST_PROXY` | Number of proxies in front, for correct client IPs | 0 |

Set `GEMINI_API_KEY` in the backend `.env` file only (or in the backend host's environment). Never prefix it with `VITE_` or put it in React code. The server loads `.env` via `npm run dev`; the Gemini client is created only in `src/server.ts`.
Weather uses Open-Meteo server-side and does not require a `WEATHER_API_KEY`.

## Import the dataset
The supplied dataset is in `data/challenge-dataset/twiggy_genie_v1/`, with a matching `data/mapping.json`.
Build and check the mapping before writing:

       npm run build
       npm run import:check
       npm run import

With Docker: `docker compose exec app node dist/src/import.js data/mapping.json`

A blank allergen cell means unknown, which blocks that dish for anyone with an allergy.

## Deploy
Any host that runs a Dockerfile, with a MongoDB Atlas database. Set `MONGODB_URI`, `GEMINI_API_KEY` and
`TRUST_PROXY=1` (behind one proxy). Serve over HTTPS only. Import the dataset from your machine using the Atlas URI.

## Evaluation results
<!-- eval:start -->
Not run yet.
<!-- eval:end -->

## Status and known limitations
- The supplied dataset is included and mapped; import it into the database used by the running app with the commands above.
- Microphone and speech playback depend on browser Web Speech API support and user permission; browser/device coverage varies.
- Group invitations expire after 24 hours and support up to 20 members. Updates are polled every 3 seconds rather than pushed over a WebSocket.
- Not deployed. The Gemini flow still requires a valid server-side `GEMINI_API_KEY`.
- MCP Inspector not tried; MCP is tested with the official client library.
- External MCP clients can call `place_order` without a human seeing the preview.
- Explicit diet, Jain, allergen and rupee-budget constraints stated in chat are carried into later tool calls and rechecked in the domain layer.
- Login token is kept in localStorage. Rate limits are per process.
- ETA assumes 20 km/h in a straight line. No delivery fee or tax.
