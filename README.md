# Q — TikTok LIVE Queue

ระบบจองคิวดูดวงสำหรับ TikTok LIVE แบบ Web-only ใช้ Cloudflare Workers, D1, R2 และ Thunder Solution API

## ข้อกำหนดธุรกิจ
- ช่องทางรับคิว: เว็บไซต์เท่านั้น
- การเรียงคิว: เวลายืนยันการชำระ (paid_at) จากเก่าไปใหม่
- ป้ายคิวแสดง: หมายเลขคิว + TikTok username
- ผู้ดูแล: ผู้ดำเนินรายการ 1 คน
- บริการฟรี: สร้างคิวได้ทันทีโดยไม่ต้องชำระเงิน
- บริการที่มีราคา: ต้องสร้าง PromptPay QR และตรวจสอบสลิปก่อนเข้าคิว
- LIVE Session เป็นรอบการให้บริการแต่ละไลฟ์ และมีหน้า Overlay สำหรับ Browser Source

## เมนูแอดมิน
- ภาพรวม (Dashboard)
- รอบ LIVE
- คิว LIVE และควบคุมคิว (เรียก / เริ่ม / เสร็จ / ข้าม / เรียกซ้ำ / พักคิว)
- LIVE Overlay
- จัดการบริการและราคา (รวมบริการฟรี)
- รายการจอง
- ตรวจสอบสลิป / ประวัติการชำระ
- ลูกค้า
- โปรโมชั่น / โค้ดส่วนลด
- รายงาน
- ตั้งค่าระบบ (PromptPay, Thunder และหน้าร้าน)

## เส้นทางหน้าเว็บ
- / หน้าจองคิวลูกค้า
- /dashboard หน้าแอดมิน (มีช่องกรอกรหัสในเส้นทางนี้เท่านั้น)
- /overlay/:sessionId หน้าจอ Overlay สำหรับ OBS/Browser Source
- /api/* API

## เข้าสู่ระบบแอดมิน
ตั้งรหัสด้วย Cloudflare Worker Secret ไม่ฝังรหัสลง GitHub:

~~~bash
npx wrangler secret put ADMIN_SECRET
# ใส่ค่า: A7621028
npx wrangler secret put THUNDER_API_KEY
~~~

เก็บรหัสแอดมินใน Cloudflare Worker Secret ชื่อ ADMIN_SECRET เท่านั้น ห้ามบันทึกค่า secret ลง repository

## Thunder Solution
- สร้าง PromptPay QR ผ่าน API v1 POST https://api.thunder.in.th/v1/qr/generate
- ตรวจสลิปธนาคารผ่าน API v2 POST https://api.thunder.in.th/v2/verify/bank
- ใช้การตรวจยอดและตรวจสลิปซ้ำก่อนเข้าคิว
- ต้องตั้งค่า PromptPay เบอร์รับเงินในหน้า ตั้งค่าระบบ ก่อนเปิดรับชำระเงินจริง
- API key ต้องอยู่ใน Worker Secret เท่านั้น

## Cloudflare Resources
- Worker: Q
- D1: fortune_queue
- R2: fortune-queue-assets

## Migrations
มี migration เริ่มต้น 0001_initial.sql และ migration เสริม 0002_admin_and_operations.sql

~~~bash
# Current remote database schema is already provisioned; do not re-run non-idempotent ALTER migrations.
npx wrangler deploy
~~~

## Security
- Admin session เป็น HttpOnly/Secure/SameSite cookie และ hash token ก่อนเก็บใน D1
- รูปสลิปเก็บใน R2 ด้วย object key แบบ private; อ่านได้ผ่าน API ที่ต้องเป็นแอดมินเท่านั้น
- ราคาและชื่อบริการถูก snapshot ไว้ใน booking
- ไม่บันทึกรหัสผ่านหรือ Thunder API key ลง repository
