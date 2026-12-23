# Tomato delivery backend
Node 22.13+, no npm dependencies.

    EVAL_ENABLED=true JWT_SECRET=change-me ADMIN_PASSWORD=change-me npm start
    npm test
    npm run simulate      # in a second terminal

The deployed base URL (`/`) opens the interactive API docs. The OpenAPI spec is at `/openapi.json`, and health status is at `/health`.
The live tracking demo is at `/demo` (needs EVAL_ENABLED=true; demo only, uses the default webhook secret).

## Screenshots

Live order tracking:

![Order delivered on the live tracking map](screenshots/tracking-delivered.png)

![Order tracking while waiting for a rider](screenshots/tracking-in-progress.png)

API documentation and health check:

![Tomato API documentation](screenshots/api-docs.png)

![Tomato API health check](screenshots/health-check.png)

## Env
PORT, DB_PATH, JWT_SECRET, ADMIN_PASSWORD (login email `admin`), EVAL_ENABLED, WEBHOOK_SECRET (default `whsec_aiopen_r2_test`),
OFFER_TTL_MS (30000), OFFLINE_MS (60000), RADIUS_KM (5), RATE_LIMIT (50/s), ANTHROPIC_API_KEY and SUPPORT_MODEL (optional).

## Modules
core (config, JWT, errors, SQLite), geo (grid index), orders (state machine, queue, dispatch, ETA), support, server (routes, SSE, webhook).

## Design notes
**No double assignment.** One Node process. Offer creation and accept are synchronous, so nothing interleaves between check and write.
An order has at most one live offer; live offers count against rider capacity; accept re-checks everything.

**Late accept.** Rejected with `409 OFFER_EXPIRED`, even if the worker has not yet marked it. The order moves to the next rider.

**Location writes.** Pings touch memory only (O(1)), never disk. 100 riders is 20 writes/s. To scale: Redis GEOADD with TTL keys,
a Redis/BullMQ queue, Postgres with `UPDATE ... WHERE rider_id IS NULL` plus a locked rider row for capacity, Redis pub/sub for SSE fan-out.

## Tracking
`GET /api/orders/:id/track` (SSE, Bearer header or `?token=`). Events: `snapshot`, `status`, `location`; each carries the order, rider_location and eta_seconds.

## Limits
Run exactly ONE instance. The queue is in process (rebuilt from orders on restart). Rider positions reset on restart until the next ping.
Mount a volume at `/data` to keep the database. Replayed webhooks return 200 `duplicate:true` with no effect; timestamps older than 5 minutes get 401.
ETA is straight-line distance x 1.3 at observed speed, with a 15 minute prep assumption; no traffic data.
The LLM support path has a template fallback.
