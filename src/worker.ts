export interface Env {
  DB: D1Database;
  ASSETS: R2Bucket;
  APP_NAME: string;
  QUEUE_ORDER: string;
  QUEUE_DISPLAY: string;
  THUNDER_API_KEY?: string;
  ADMIN_SECRET?: string;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const id = (prefix: string) =>
  prefix + "_" + crypto.randomUUID().replaceAll("-", "");

async function nextSequence(db: D1Database, sessionId: string) {
  const row = await db
    .prepare(
      "SELECT COALESCE(MAX(queue_sequence), 0) + 1 AS next FROM queue_tickets WHERE live_session_id = ?"
    )
    .bind(sessionId)
    .first<{ next: number }>();
  return row?.next ?? 1;
}

function customerPage() {
  return [
    "<!doctype html><html lang='th'><head><meta charset='utf-8'>",
    "<meta name='viewport' content='width=device-width,initial-scale=1'>",
    "<title>Fortune Queue</title>",
    "<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;background:#120f1b;color:#fff}.card{background:#211b2d;border:1px solid #3b3150;border-radius:16px;padding:20px;margin:16px 0}input,textarea,button{width:100%;box-sizing:border-box;padding:12px;margin:7px 0;border-radius:10px;border:1px solid #51456b;background:#17131f;color:#fff}button{cursor:pointer;background:#7c4dff;border:0;font-weight:700}.muted{color:#bdb5ca}</style>",
    "</head><body><h1>🔮 Fortune Queue</h1>",
    "<p class='muted'>จองคิวดูดวง TikTok LIVE</p>",
    "<div class='card'><h2>จองคิว</h2>",
    "<label>รอบ LIVE ID</label><input id='session' placeholder='LIVE_SESSION_ID'>",
    "<label>TikTok Username</label><input id='tiktok' placeholder='@username'>",
    "<label>ชื่อที่ใช้เรียก</label><input id='name' placeholder='ชื่อเล่น'>",
    "<label>Service ID</label><input id='service' placeholder='SERVICE_ID'>",
    "<label>คำถาม</label><textarea id='question' rows='4'></textarea>",
    "<label><input id='allow' type='checkbox' checked style='width:auto'> อนุญาตให้อ่านคำถามในไลฟ์</label>",
    "<button onclick='book()'>ยืนยันการจอง</button><pre id='result'></pre></div>",
    "<script>async function book(){const r=await fetch('/api/bookings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({live_session_id:session.value,tiktok_username:tiktok.value,display_name:name.value,service_id:service.value,question:question.value,allow_live_reading:allow.checked})});document.querySelector('#result').textContent=JSON.stringify(await r.json(),null,2)}</script>",
    "</body></html>"
  ].join("");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response(customerPage(), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "GET" && url.pathname === "/api/services") {
      const result = await env.DB.prepare(
        "SELECT id,name,description,price_satang,duration_minutes,is_free FROM services WHERE is_active=1 ORDER BY name"
      ).all();
      return json({ services: result.results });
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/queue/")) {
      const sessionId = url.pathname.split("/").pop()!;
      const result = await env.DB.prepare(
        "SELECT q.ticket_no,q.queue_sequence,q.status,c.tiktok_username,b.service_name_snapshot FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id JOIN customers c ON c.id=b.customer_id WHERE q.live_session_id=? ORDER BY q.queue_sequence"
      ).bind(sessionId).all();
      return json({ queue: result.results });
    }

    if (request.method === "POST" && url.pathname === "/api/bookings") {
      const body = await request.json<any>();
      if (!body.live_session_id || !body.tiktok_username || !body.display_name || !body.service_id || !body.question) {
        return json({ error: "ข้อมูลไม่ครบ" }, 400);
      }

      const service = await env.DB.prepare(
        "SELECT * FROM services WHERE id=? AND is_active=1"
      ).bind(body.service_id).first<any>();

      if (!service) return json({ error: "ไม่พบบริการ" }, 404);

      const session = await env.DB.prepare(
        "SELECT * FROM live_sessions WHERE id=? AND status IN ('OPEN','LIVE')"
      ).bind(body.live_session_id).first<any>();

      if (!session) return json({ error: "รอบ LIVE ไม่เปิดรับคิว" }, 400);

      const customerId = id("cus");
      const bookingId = id("bk");
      const bookingNo =
        "BK-" +
        new Date().toISOString().slice(0, 10).replaceAll("-", "") +
        "-" +
        crypto.randomUUID().slice(0, 6).toUpperCase();

      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO customers(id,tiktok_username,display_name,phone) VALUES(?,?,?,?)"
        ).bind(customerId, body.tiktok_username, body.display_name, body.phone ?? null),
        env.DB.prepare(
          "INSERT INTO bookings(id,booking_no,live_session_id,customer_id,service_id,service_name_snapshot,price_satang,question,allow_live_reading,status) VALUES(?,?,?,?,?,?,?,?,?,?)"
        ).bind(
          bookingId,
          bookingNo,
          body.live_session_id,
          customerId,
          body.service_id,
          service.name,
          service.price_satang,
          body.question,
          body.allow_live_reading ? 1 : 0,
          service.price_satang === 0 ? "PAID" : "PENDING_PAYMENT"
        ),
      ]);

      if (service.price_satang === 0) {
        const seq = await nextSequence(env.DB, body.live_session_id);
        const ticket = "Q" + String(seq).padStart(3, "0");

        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO queue_tickets(id,booking_id,live_session_id,ticket_no,queue_sequence) VALUES(?,?,?,?,?)"
          ).bind(id("qt"), bookingId, body.live_session_id, ticket, seq),
          env.DB.prepare(
            "UPDATE bookings SET paid_at=CURRENT_TIMESTAMP WHERE id=?"
          ).bind(bookingId),
        ]);

        return json({
          booking_no: bookingNo,
          status: "PAID",
          ticket_no: ticket,
        });
      }

      return json({
        booking_no: bookingNo,
        status: "PENDING_PAYMENT",
        amount_satang: service.price_satang,
        payment_required: true,
        next_step: "POST /api/payments/qr",
      });
    }

    if (request.method === "POST" && url.pathname === "/api/payments/qr") {
      return json({
        error: "Thunder adapter not configured",
        message: "สร้าง QR ผ่าน Thunder จาก Worker secret และยืนยันยอดจากฐานข้อมูลของ booking",
      }, 501);
    }

    if (request.method === "POST" && url.pathname === "/api/admin/queue/next") {
      const auth = request.headers.get("x-admin-secret");
      if (!env.ADMIN_SECRET || auth !== env.ADMIN_SECRET) return json({ error: "unauthorized" }, 401);

      const body = await request.json<any>();
      const row = await env.DB.prepare(
        "SELECT q.id,q.ticket_no,q.queue_sequence,c.tiktok_username,b.service_name_snapshot,b.question FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id JOIN customers c ON c.id=b.customer_id WHERE q.live_session_id=? AND q.status='WAITING' ORDER BY q.queue_sequence LIMIT 1"
      ).bind(body.live_session_id).first<any>();

      if (!row) return json({ error: "ไม่มีคิวรอ" }, 404);

      await env.DB.batch([
        env.DB.prepare(
          "UPDATE queue_tickets SET status='CALLED',called_at=CURRENT_TIMESTAMP WHERE id=?"
        ).bind(row.id),
        env.DB.prepare(
          "INSERT INTO queue_events(id,queue_ticket_id,event_type) VALUES(?,?,?)"
        ).bind(id("evt"), row.id, "CALLED"),
      ]);

      return json({ ticket: row });
    }

    if (
      request.method === "POST" &&
      url.pathname.match(/^\/api\/admin\/queue\/[^/]+\/start$/)
    ) {
      const auth = request.headers.get("x-admin-secret");
      if (!env.ADMIN_SECRET || auth !== env.ADMIN_SECRET) return json({ error: "unauthorized" }, 401);

      const ticketId = url.pathname.split("/")[4];
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE queue_tickets SET status='IN_PROGRESS',started_at=CURRENT_TIMESTAMP WHERE id=? AND status='CALLED'"
        ).bind(ticketId),
        env.DB.prepare(
          "INSERT INTO queue_events(id,queue_ticket_id,event_type) VALUES(?,?,?)"
        ).bind(id("evt"), ticketId, "STARTED"),
      ]);

      return json({ ok: true });
    }

    if (
      request.method === "POST" &&
      url.pathname.match(/^\/api\/admin\/queue\/[^/]+\/complete$/)
    ) {
      const auth = request.headers.get("x-admin-secret");
      if (!env.ADMIN_SECRET || auth !== env.ADMIN_SECRET) return json({ error: "unauthorized" }, 401);

      const ticketId = url.pathname.split("/")[4];
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE queue_tickets SET status='COMPLETED',completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='IN_PROGRESS'"
        ).bind(ticketId),
        env.DB.prepare(
          "UPDATE bookings SET status='COMPLETED',completed_at=CURRENT_TIMESTAMP WHERE id=(SELECT booking_id FROM queue_tickets WHERE id=?)"
        ).bind(ticketId),
        env.DB.prepare(
          "INSERT INTO queue_events(id,queue_ticket_id,event_type) VALUES(?,?,?)"
        ).bind(id("evt"), ticketId, "COMPLETED"),
      ]);

      return json({ ok: true });
    }

    return json({ error: "not_found" }, 404);
  },
};
