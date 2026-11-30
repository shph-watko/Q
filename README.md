# Fortune Queue

TikTok LIVE Tarot booking and paid queue system.

## Business rules
- Booking channel: Web only
- Queue ordering: payment-confirmed time (`paid_at`)
- Queue display: ticket number + TikTok username
- Team: one operator
- Free services bypass payment and enter queue after booking confirmation
- Paid services require Thunder QR + slip verification before queue assignment

## Stack
- Cloudflare Workers
- Cloudflare D1
- Cloudflare R2
- GitHub
- Thunder payment API

## Cloudflare resources
- D1: `fortune_queue`
- R2: `fortune-queue-assets`

## Security
Payment secrets stay in Worker secrets. Slip images are stored in R2 under private object keys. Booking price is snapshotted at booking time.
