# Demo (about 6 minutes)
1. **Intro (30s):** problem, one deployable, module list from README.
2. **Docs and auth (45s):** open `/`; show a 401 and a 403 with the same error shape.
3. **Order and payment (60s):** create actors; POST the same Idempotency-Key twice (same id); try ACCEPTED before payment (PAYMENT_REQUIRED).
4. **Dispatch (90s):** ping two riders, mark READY, show the offer, let it expire, accept the old one (OFFER_EXPIRED), accept the new one.
5. **Tracking (60s):** open `/demo`, click Place demo order. Or use `curl -N "$URL/api/orders/$ID/track?token=$TOKEN"`, send pings, watch location and ETA change.
6. **Support (30s):** ask "why is it late?"; show `facts` beside the answer; admin `/api/ops/delays`.
7. **Load (45s):** `npm run simulate`; point at zero double assignments.
8. **Q&A:** use README "Design notes" and say the single-instance limit up front.
