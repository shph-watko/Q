# Q — TikTok LIVE booking and queue system

## Included
- `src/worker.ts`: Cloudflare Worker API, booking/payment verification, admin routes and R2 slip handling.
- `src/ui.ts`: customer page, `/dashboard` admin interface and LIVE overlay.
- `migrations/`: initial D1 schema and admin/operations additions.
- `wrangler.toml`: Cloudflare Worker script ID `q` (ชื่อที่แสดงบนหน้าเว็บคือ `Q`), D1 and R2 bindings.

## UI design
Uses IBM Plex Sans Thai + Inter, SVG icons, and a centered custom modal. Palette is derived from the supplied reference: light yellow `#F7DD72`, golden yellow `#F5D13B`, peach `#F7D3A1`, light blue `#ADD6EC`, white, light grey, plus black text. It avoids the non-recommended purples, dark blues and darker greys. No TH Sarabun PSK, sticker emoji, or SweetAlert2.

## Production URL

Cloudflare Workers.dev is enabled for Worker `q`. The expected public URL is `https://q.hr-phonixcenter.workers.dev` (root booking page), with admin at `/dashboard` and overlay at `/overlay/:sessionId`.

## Routes
- `/`: customer booking
- `/dashboard`: admin login and management inside the same page
- `/overlay/:sessionId`: LIVE overlay for OBS Browser Source
- `/api/*`: public and authenticated admin APIs

## Admin secret
Set this through the Cloudflare CLI prompt; do not commit the value into files:

```bash
npx wrangler secret put ADMIN_SECRET
```

Enter the requested admin password when prompted in the CLI. The value is intentionally not embedded in source/config files. Admin sessions use an HttpOnly, Secure, SameSite cookie and hashed tokens in D1.

## Thunder
Set the Thunder API key as a Worker secret:

```bash
npx wrangler secret put THUNDER_API_KEY
```

Set PromptPay recipient number and shop settings inside `/dashboard` before enabling paid bookings. QR generation uses Thunder API v1; slip checking uses Thunder API v2. Slip uploads are limited to 4 MB and stored in private R2 keys; successful checks require duplicate and amount checks before ticket creation.

## Deploy
```bash
npx wrangler deploy
```

The existing Cloudflare account already has Worker bindings configured in `wrangler.toml`, D1 `fortune_queue`, and R2 `fortune-queue-assets`. The D1 schema was already applied to the existing remote database while setting up this project. Do not blindly re-run the existing migrations against that already-provisioned database: the `ALTER TABLE` statements are not idempotent. For a brand-new database, apply migrations in numerical order once.

## Operational rules
- Web-only booking.
- Queue sorted by payment-confirmed time (`paid_at`), with sequence as tie-breaker.
- Ticket number and TikTok username are displayed.
- Single operator workflow.
- Free services create a queue ticket immediately; paid services are queued only after Thunder slip verification.

## Production checklist
- Before admin use, set `ADMIN_SECRET` in Cloudflare Worker Secrets. Set `THUNDER_API_KEY` after obtaining a Thunder developer API key. Neither secret is currently present in the Worker until configured.
- After admin login is configured, set the PromptPay recipient and shop settings in `/dashboard`.
- Run a real paid test and a duplicate-slip test before accepting customers.
- A basic output-escaping layer is applied to API data before HTML rendering. Add production rate limiting / anti-bot controls before opening to the public.
