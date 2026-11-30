export interface Env {
  DB: D1Database;
  ASSETS: R2Bucket;
  APP_NAME: string;
  ADMIN_SECRET?: string;
  THUNDER_API_KEY?: string;
}

type Row = Record<string, any>;
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const uid = (p: string) => p + "_" + crypto.randomUUID().replaceAll("-", "");
const now = () => new Date().toISOString();
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const amount = (satang: number) => (Number(satang || 0) / 100).toLocaleString("th-TH", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const secretHash = async (s: string) => {
  const data = new TextEncoder().encode(s);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
};
const safeEqual = (a: string, b: string) => {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
};
const cookie = (request: Request, key: string) => {
  const raw = request.headers.get("Cookie") || "";
  const found = raw.split(";").map(x => x.trim()).find(x => x.startsWith(key + "="));
  return found ? decodeURIComponent(found.slice(key.length + 1)) : "";
};
const setCookie = (token: string, request: Request) => "q_session=" + encodeURIComponent(token) + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200";
const clearCookie = "q_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
async function isAdmin(request: Request, env: Env) {
  const token = cookie(request, "q_session");
  if (!token) return false;
  const hash = await secretHash(token);
  const row = await env.DB.prepare("SELECT id FROM admin_sessions WHERE token_hash=? AND expires_at>?").bind(hash, now()).first();
  if (!row) return false;
  await env.DB.prepare("UPDATE admin_sessions SET last_seen_at=? WHERE id=?").bind(now(), row.id).run();
  return true;
}
async function setting(env: Env, key: string, fallback = "") {
  const row = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key=?").bind(key).first<{ setting_value: string }>();
  return row?.setting_value ?? fallback;
}
async function createTicket(env: Env, booking: Row, customer: Row) {
  const counter = await env.DB.prepare("UPDATE live_sessions SET queue_counter=queue_counter+1 WHERE id=? RETURNING queue_counter").bind(booking.live_session_id).first<{ queue_counter: number }>();
  if (!counter) throw new Error("ไม่พบรอบ LIVE");
  const sequence = counter.queue_counter;
  const ticketNo = "Q" + String(sequence).padStart(3, "0");
  const ticketId = uid("qt");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO queue_tickets(id,booking_id,live_session_id,ticket_no,queue_sequence,status) VALUES(?,?,?,?,?,'WAITING')").bind(ticketId, booking.id, booking.live_session_id, ticketNo, sequence),
    env.DB.prepare("INSERT INTO queue_events(id,queue_ticket_id,event_type,actor) VALUES(?,?,?,'system')").bind(uid("evt"), ticketId, "CREATED")
  ]);
  return { id: ticketId, ticket_no: ticketNo, queue_sequence: sequence, tiktok_username: customer.tiktok_username };
}
import { customerPage, dashboardPage, overlayPage } from "./ui.js";
async function verifySlip(env: Env, payment: Row, file: File) {
  if (!env.THUNDER_API_KEY) throw new Error("ยังไม่ได้ตั้งค่า THUNDER_API_KEY");
  const form = new FormData();
  form.append("image", file, file.name || "slip");
  form.append("checkDuplicate", "true");
  form.append("matchAmount", String(payment.amount_satang / 100));
  const response = await fetch("https://api.thunder.in.th/v2/verify/bank", { method: "POST", headers: { Authorization: "Bearer " + env.THUNDER_API_KEY }, body: form });
  const data: Row = await response.json();
  if (!response.ok || data.success === false) throw new Error(data.message || "Thunder ตรวจสอบสลิปไม่สำเร็จ");
  const result: Row = data.data || data;
  const duplicate = result.isDuplicate === true;
  const matched = result.isAmountMatched === true || Number(result.amountInSlip) === payment.amount_satang / 100 || Number(result.rawSlip?.amount?.amount) === payment.amount_satang / 100;
  return { valid: !duplicate && matched, duplicate, matched, result, raw: data };
}
async function checkStoredSlip(env: Env, payment: Row) {
  if (!payment.slip_object_key) throw new Error("ไม่พบไฟล์สลิป");
  const object = await env.ASSETS.get(payment.slip_object_key);
  if (!object) throw new Error("ไม่พบไฟล์สลิปใน R2");
  const blob = new File([await object.arrayBuffer()], "slip." + (object.httpMetadata?.contentType === "image/png" ? "png" : "jpg"), { type: object.httpMetadata?.contentType || "image/jpeg" });
  const v = await verifySlip(env, payment, blob);
  return v;
}
async function finalizePayment(env: Env, payment: Row, result: Row) {
  const booking = await env.DB.prepare("SELECT * FROM bookings WHERE id=?").bind(payment.booking_id).first<Row>();
  if (!booking) throw new Error("ไม่พบรายการจอง");
  const customer = await env.DB.prepare("SELECT * FROM customers WHERE id=?").bind(booking.customer_id).first<Row>();
  if (!customer) throw new Error("ไม่พบข้อมูลลูกค้า");
  const ref = result.result?.rawSlip?.transRef || result.result?.raw?.transRef || result.raw?.data?.rawSlip?.transRef || result.raw?.data?.transRef || result.raw?.transRef || null;
  await env.DB.prepare("UPDATE payments SET status='PAID',paid_at=?,verified_at=?,provider_reference=COALESCE(?,provider_reference),verification_result_json=? WHERE id=?").bind(now(), now(), ref, JSON.stringify(result.raw), payment.id).run();
  await env.DB.prepare("UPDATE bookings SET status='PAID',paid_at=?,updated_at=? WHERE id=?").bind(now(), now(), booking.id).run();
  const existing = await env.DB.prepare("SELECT id,ticket_no FROM queue_tickets WHERE booking_id=?").bind(booking.id).first<Row>();
  if (existing) return { ticket_no: existing.ticket_no };
  const ticket = await createTicket(env, booking, customer);
  return ticket;
}
async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  if (method === "GET" && path === "/") return new Response(customerPage(), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (method === "GET" && path === "/dashboard") return new Response(dashboardPage(), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (method === "GET" && path.startsWith("/overlay/")) return new Response(overlayPage(path.split("/")[2] || ""), { headers: { "content-type": "text/html; charset=utf-8" } });
  if (method === "GET" && path === "/api/services") {
    const rows = await env.DB.prepare("SELECT id,name,description,price_satang,duration_minutes,is_free FROM services WHERE is_active=1 ORDER BY name").all();
    return json({ services: rows.results });
  }
  if (method === "GET" && path === "/api/sessions/open") {
    const rows = await env.DB.prepare("SELECT id,title,tiktok_handle,starts_at,status FROM live_sessions WHERE status IN ('OPEN','LIVE') AND (booking_closes_at IS NULL OR booking_closes_at>?) ORDER BY starts_at").bind(now()).all();
    return json({ sessions: rows.results });
  }
  if (method === "GET" && path.startsWith("/api/overlay/")) {
    const sid = path.split("/").pop() || "";
    const current = await env.DB.prepare("SELECT q.ticket_no,q.status,c.tiktok_username FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id JOIN customers c ON c.id=b.customer_id WHERE q.live_session_id=? AND q.status IN ('CALLED','IN_PROGRESS') ORDER BY q.called_at DESC LIMIT 1").bind(sid).first();
    const waiting = await env.DB.prepare("SELECT q.ticket_no,c.tiktok_username FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id JOIN customers c ON c.id=b.customer_id WHERE q.live_session_id=? AND q.status='WAITING' ORDER BY b.paid_at,q.queue_sequence LIMIT 5").bind(sid).all();
    return json({ current, waiting: waiting.results });
  }
  if (method === "GET" && path === "/api/bookings/status") {
    const no = url.searchParams.get("booking_no") || "";
    const row = await env.DB.prepare("SELECT b.booking_no,b.status,b.service_name_snapshot,b.price_satang,c.tiktok_username,q.ticket_no FROM bookings b JOIN customers c ON c.id=b.customer_id LEFT JOIN queue_tickets q ON q.booking_id=b.id WHERE b.booking_no=?").bind(no).first();
    return row ? json(row) : json({ error: "ไม่พบเลขที่จอง" }, 404);
  }
  if (method === "POST" && path === "/api/bookings") {
    const body = (await request.json()) as Row;
    if (!body.live_session_id || !body.service_id || !body.tiktok_username || !body.display_name || !body.question) return json({ error: "กรุณากรอกข้อมูลให้ครบ" }, 400);
    const service = await env.DB.prepare("SELECT * FROM services WHERE id=? AND is_active=1").bind(body.service_id).first<Row>();
    if (!service) return json({ error: "ไม่พบบริการ" }, 404);
    const session = await env.DB.prepare("SELECT * FROM live_sessions WHERE id=? AND status IN ('OPEN','LIVE') AND (booking_closes_at IS NULL OR booking_closes_at>?)").bind(body.live_session_id, now()).first<Row>();
    if (!session) return json({ error: "รอบ LIVE ไม่เปิดรับจอง" }, 400);
    if (session.max_queue) {
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM queue_tickets WHERE live_session_id=? AND status NOT IN ('CANCELLED','COMPLETED','SKIPPED','NO_SHOW')").bind(session.id).first<{ n: number }>();
      if ((count?.n || 0) >= session.max_queue) return json({ error: "รอบ LIVE นี้เต็มแล้ว" }, 400);
    }
    let discount = 0, promoCode: string | null = null;
    if (body.promo_code) {
      const promo = await env.DB.prepare("SELECT * FROM promotions WHERE code=? COLLATE NOCASE AND is_active=1 AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>=?) AND (usage_limit IS NULL OR uses<usage_limit)").bind(String(body.promo_code).trim(), now(), now()).first<Row>();
      if (!promo) return json({ error: "โค้ดส่วนลดไม่ถูกต้องหรือหมดอายุ" }, 400);
      discount = promo.discount_type === "PERCENT" ? Math.floor(service.price_satang * Math.min(promo.discount_value, 100) / 100) : Math.min(service.price_satang, promo.discount_value * 100);
      promoCode = promo.code;
      await env.DB.prepare("UPDATE promotions SET uses=uses+1 WHERE id=?").bind(promo.id).run();
    }
    const net = Math.max(0, service.price_satang - discount);
    const customerId = uid("cus"), bookingId = uid("bk");
    const bookingNo = "BK-" + new Date().toISOString().slice(0,10).replaceAll("-","") + "-" + crypto.randomUUID().slice(0,6).toUpperCase();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO customers(id,tiktok_username,display_name,phone) VALUES(?,?,?,?)").bind(customerId, String(body.tiktok_username).replace(/^@/,"").slice(0,40), String(body.display_name).slice(0,80), body.phone || null),
      env.DB.prepare("INSERT INTO bookings(id,booking_no,live_session_id,customer_id,service_id,service_name_snapshot,price_satang,question,allow_live_reading,status,discount_satang,promotion_code) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(bookingId, bookingNo, session.id, customerId, service.id, service.name, service.price_satang, String(body.question).slice(0,1200), body.allow_live_reading ? 1 : 0, net === 0 ? "PAID" : "PENDING_PAYMENT", discount, promoCode)
    ]);
    if (net === 0) {
      await env.DB.prepare("UPDATE bookings SET paid_at=?,updated_at=? WHERE id=?").bind(now(), now(), bookingId).run();
      const ticket = await createTicket(env, { id: bookingId, live_session_id: session.id }, { tiktok_username: String(body.tiktok_username).replace(/^@/,"") });
      return json({ booking_no: bookingNo, status: "PAID", ticket_no: ticket.ticket_no, tiktok_username: ticket.tiktok_username, service_name_snapshot: service.name });
    }
    await env.DB.prepare("INSERT INTO payments(id,booking_id,amount_satang,provider,status) VALUES(?,?,?,'THUNDER','PENDING')").bind(uid("pay"), bookingId, net).run();
    return json({ booking_no: bookingNo, status: "PENDING_PAYMENT", amount_satang: net, discount_satang: discount, service_name_snapshot: service.name });
  }
  if (method === "POST" && path === "/api/payments/qr") {
    const body = (await request.json()) as Row, booking = await env.DB.prepare("SELECT * FROM bookings WHERE booking_no=?").bind(body.booking_no).first<Row>();
    if (!booking || booking.status !== "PENDING_PAYMENT") return json({ error: "ไม่พบรายการที่รอชำระเงิน" }, 404);
    if (!env.THUNDER_API_KEY) return json({ error: "ระบบชำระเงินยังไม่ได้ตั้งค่า Thunder API Key" }, 503);
    const msisdn = await setting(env, "promptpay_msisdn");
    if (!msisdn) return json({ error: "กรุณาตั้งค่า PromptPay ในหน้าแอดมินก่อนเปิดรับชำระ" }, 400);
    const payment = await env.DB.prepare("SELECT * FROM payments WHERE booking_id=? AND status='PENDING' ORDER BY created_at DESC LIMIT 1").bind(booking.id).first<Row>();
    if (!payment) return json({ error: "ไม่พบรายการชำระเงิน" }, 404);
    const res = await fetch("https://api.thunder.in.th/v1/qr/generate", { method:"POST", headers:{ "content-type":"application/json", Authorization:"Bearer "+env.THUNDER_API_KEY }, body:JSON.stringify({ type:"PROMPTPAY", msisdn, amount:payment.amount_satang/100 }) });
    const data: Row = await res.json();
    if (!res.ok || data.success === false) return json({ error:data.message || "สร้าง QR ไม่สำเร็จ" }, 502);
    const d: Row = data.data || data;
    await env.DB.prepare("UPDATE payments SET qr_payload=? WHERE id=?").bind(d.payload || "", payment.id).run();
    return json({ amount_satang:payment.amount_satang, image:d.image, mime:d.mime || "image/png", payload:d.payload });
  }
  if (method === "POST" && path === "/api/payments/slip") {
    const form = await request.formData();
    const bookingNo = String(form.get("booking_no") || ""), file = form.get("slip");
    if (!(file instanceof File)) return json({ error:"กรุณาเลือกไฟล์สลิป" },400);
    if (file.size > 4 * 1024 * 1024) return json({ error:"ไฟล์สลิปต้องไม่เกิน 4 MB" },400);
    if (!["image/jpeg","image/png","image/webp","image/gif"].includes(file.type)) return json({ error:"รองรับเฉพาะ JPEG, PNG, WebP และ GIF" },400);
    const booking = await env.DB.prepare("SELECT * FROM bookings WHERE booking_no=? AND status='PENDING_PAYMENT'").bind(bookingNo).first<Row>();
    if (!booking) return json({ error:"ไม่พบรายการจองที่รอชำระเงิน" },404);
    const payment = await env.DB.prepare("SELECT * FROM payments WHERE booking_id=? AND status IN ('PENDING','REJECTED','FAILED') ORDER BY created_at DESC LIMIT 1").bind(booking.id).first<Row>();
    if (!payment) return json({ error:"ไม่พบรายการชำระเงินที่รอตรวจ" },404);
    const key = "slips/"+booking.id+"/"+crypto.randomUUID();
    await env.ASSETS.put(key, file.stream(), { httpMetadata:{contentType:file.type}, customMetadata:{booking:booking.booking_no} });
    await env.DB.prepare("UPDATE payments SET slip_object_key=?,uploaded_at=?,status='VERIFYING',rejection_reason=NULL WHERE id=?").bind(key,now(),payment.id).run();
    try {
      const check = await verifySlip(env, payment, file);
      if (!check.valid) {
        await env.DB.prepare("UPDATE payments SET status=?,rejection_reason=?,verification_result_json=? WHERE id=?").bind(check.duplicate?"DUPLICATE":"REJECTED",check.duplicate?"สลิปนี้ถูกใช้แล้ว":"ยอดเงินในสลิปไม่ตรงกับรายการจอง",JSON.stringify(check.raw),payment.id).run();
        return json({ error:check.duplicate?"สลิปนี้ถูกใช้งานแล้ว":"ยอดเงินไม่ตรง กรุณาตรวจสอบสลิป",status:check.duplicate?"DUPLICATE":"REJECTED" },400);
      }
      const ticket = await finalizePayment(env,payment,check);
      return json({ ok:true,message:"ตรวจสอบสลิปสำเร็จ เข้าคิวแล้ว",ticket_no:ticket.ticket_no });
    } catch(e) {
      await env.DB.prepare("UPDATE payments SET status='REJECTED',rejection_reason=? WHERE id=?").bind(e instanceof Error?e.message:"ตรวจสอบไม่สำเร็จ",payment.id).run();
      return json({ error:e instanceof Error?e.message:"ตรวจสอบสลิปไม่สำเร็จ" },502);
    }
  }
  if (method === "POST" && path === "/api/admin/login") {
    const body = (await request.json()) as Row;
    if (!env.ADMIN_SECRET) return json({ error:"ยังไม่ได้ตั้งค่า ADMIN_SECRET" },503);
    const inputHash = await secretHash(String(body.password || ""));
    const expectedHash = await secretHash(env.ADMIN_SECRET);
    if (!safeEqual(inputHash,expectedHash)) return json({ error:"รหัสเข้าใช้งานไม่ถูกต้อง" },401);
    const token = crypto.randomUUID()+crypto.randomUUID();
    await env.DB.prepare("INSERT INTO admin_sessions(id,token_hash,expires_at) VALUES(?,?,?)").bind(uid("adm"),await secretHash(token),new Date(Date.now()+12*60*60*1000).toISOString()).run();
    return new Response(JSON.stringify({ok:true}),{headers:{...headers,"set-cookie":setCookie(token,request)}});
  }
  if (method === "POST" && path === "/api/admin/logout") {
    const token = cookie(request,"q_session");
    if (token) await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?").bind(await secretHash(token)).run();
    return new Response(JSON.stringify({ok:true}),{headers:{...headers,"set-cookie":clearCookie}});
  }
  if (path.startsWith("/api/admin/")) {
    if (!(await isAdmin(request,env))) return json({error:"กรุณาเข้าสู่ระบบใหม่"},401);
    if (method==="GET" && path==="/api/admin/dashboard") {
      const [sessions,waiting,pending,revenue,completed,recent] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) n FROM live_sessions WHERE status IN ('OPEN','LIVE')").first<Row>(),
        env.DB.prepare("SELECT COUNT(*) n FROM queue_tickets WHERE status='WAITING'").first<Row>(),
        env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status IN ('PENDING','VERIFYING')").first<Row>(),
        env.DB.prepare("SELECT COALESCE(SUM(amount_satang),0) n FROM payments WHERE status='PAID' AND date(paid_at)=date('now')").first<Row>(),
        env.DB.prepare("SELECT COUNT(*) n FROM queue_tickets WHERE status='COMPLETED'").first<Row>(),
        env.DB.prepare("SELECT b.booking_no,b.status,b.service_name_snapshot,c.tiktok_username FROM bookings b JOIN customers c ON c.id=b.customer_id ORDER BY b.created_at DESC LIMIT 6").all<Row>()
      ]);
      const sess = await env.DB.prepare("SELECT s.id,s.title,s.status,(SELECT COUNT(*) FROM queue_tickets q WHERE q.live_session_id=s.id AND q.status='WAITING') waiting FROM live_sessions s ORDER BY s.starts_at DESC LIMIT 6").all<Row>();
      return json({stats:{open_sessions:sessions?.n||0,waiting:waiting?.n||0,pending_payments:pending?.n||0,revenue_today:revenue?.n||0,completed:completed?.n||0},sessions:sess.results,recent:recent.results});
    }
    if (method==="GET" && path==="/api/admin/sessions") {
      const rows = await env.DB.prepare("SELECT s.*,(SELECT COUNT(*) FROM queue_tickets q WHERE q.live_session_id=s.id AND q.status='WAITING') waiting FROM live_sessions s ORDER BY s.starts_at DESC").all();
      return json({sessions:rows.results});
    }
    if (method==="POST" && path==="/api/admin/sessions") {
      const b=(await request.json()) as Row;
      if(!b.title||!b.tiktok_handle||!b.starts_at)return json({error:"กรุณากรอกข้อมูลรอบ LIVE"},400);
      if(b.id) await env.DB.prepare("UPDATE live_sessions SET title=?,tiktok_handle=?,live_url=?,starts_at=?,status=?,max_queue=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(b.title,b.tiktok_handle,b.live_url||null,new Date(b.starts_at).toISOString(),b.status||"OPEN",b.max_queue||null,b.id).run();
      else await env.DB.prepare("INSERT INTO live_sessions(id,title,tiktok_handle,live_url,starts_at,status,max_queue) VALUES(?,?,?,?,?,?,?)").bind(uid("live"),b.title,b.tiktok_handle,b.live_url||null,new Date(b.starts_at).toISOString(),b.status||"OPEN",b.max_queue||null).run();
      return json({ok:true});
    }
    const pauseMatch=path.match(/^\/api\/admin\/sessions\/([^/]+)\/pause$/);
    if(method==="POST"&&pauseMatch){const row=await env.DB.prepare("SELECT paused_at FROM live_sessions WHERE id=?").bind(pauseMatch[1]).first<Row>();await env.DB.prepare("UPDATE live_sessions SET paused_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(row?.paused_at?null:now(),pauseMatch[1]).run();return json({ok:true,paused:!row?.paused_at});}
    if(method==="GET"&&path.startsWith("/api/admin/queue/")){
      const sid=path.split("/").pop()||"";
      const session=await env.DB.prepare("SELECT paused_at FROM live_sessions WHERE id=?").bind(sid).first<Row>();
      const current=await env.DB.prepare("SELECT q.*,b.question,b.service_name_snapshot,b.paid_at,c.tiktok_username,c.display_name FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id JOIN customers c ON c.id=b.customer_id WHERE q.live_session_id=? AND q.status IN ('CALLED','IN_PROGRESS') ORDER BY q.called_at DESC LIMIT 1").bind(sid).first();
      const waiting=await env.DB.prepare("SELECT q.*,b.service_name_snapshot,b.paid_at,c.tiktok_username,c.display_name FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id JOIN customers c ON c.id=b.customer_id WHERE q.live_session_id=? AND q.status='WAITING' ORDER BY b.paid_at,q.queue_sequence").bind(sid).all();
      return json({current,waiting:waiting.results,paused:!!session?.paused_at});
    }
    if(method==="POST"&&path==="/api/admin/queue/action"){
      const b=(await request.json()) as Row,action=b.action as string;
      if(action==="next"){
        const live=await env.DB.prepare("SELECT paused_at FROM live_sessions WHERE id=?").bind(b.session_id).first<Row>();
        if(live?.paused_at)return json({error:"รอบ LIVE ถูกพักคิวอยู่"},400);
        const active=await env.DB.prepare("SELECT id FROM queue_tickets WHERE live_session_id=? AND status IN ('CALLED','IN_PROGRESS')").bind(b.session_id).first();
        if(active)return json({error:"กรุณาทำคิวปัจจุบันให้เสร็จก่อน"},400);
        const next=await env.DB.prepare("SELECT q.id FROM queue_tickets q JOIN bookings b ON b.id=q.booking_id WHERE q.live_session_id=? AND q.status='WAITING' ORDER BY b.paid_at,q.queue_sequence LIMIT 1").bind(b.session_id).first<Row>();
        if(!next)return json({error:"ไม่มีคิวรอ"},404);
        await env.DB.batch([env.DB.prepare("UPDATE queue_tickets SET status='CALLED',called_at=? WHERE id=?").bind(now(),next.id),env.DB.prepare("INSERT INTO queue_events(id,queue_ticket_id,event_type) VALUES(?,?,?)").bind(uid("evt"),next.id,"CALLED")]);
        return json({ok:true});
      }
      if(!b.ticket_id)return json({error:"ไม่พบคิว"},400);
      const statusMap:Record<string,string>={start:"IN_PROGRESS",complete:"COMPLETED",skip:"SKIPPED",no_show:"NO_SHOW",recall:"CALLED"};
      const status=statusMap[action];if(!status)return json({error:"คำสั่งไม่ถูกต้อง"},400);
      const prev=await env.DB.prepare("SELECT booking_id,status FROM queue_tickets WHERE id=?").bind(b.ticket_id).first<Row>();
      if(!prev)return json({error:"ไม่พบคิว"},404);
      const allowed:Record<string,string[]>={start:["CALLED"],complete:["IN_PROGRESS"],skip:["WAITING","CALLED"],no_show:["CALLED"],recall:["WAITING","SKIPPED","NO_SHOW"]};
      if(!(allowed[action]||[]).includes(prev.status))return json({error:"ไม่สามารถเปลี่ยนสถานะจาก "+prev.status},400);
      await env.DB.batch([
        env.DB.prepare("UPDATE queue_tickets SET status=?,called_at=CASE WHEN ?='CALLED' THEN ? ELSE called_at END,started_at=CASE WHEN ?='IN_PROGRESS' THEN ? ELSE started_at END,completed_at=CASE WHEN ?='COMPLETED' THEN ? ELSE completed_at END WHERE id=?").bind(status,status,now(),status,now(),status,now(),b.ticket_id),
        env.DB.prepare("INSERT INTO queue_events(id,queue_ticket_id,event_type) VALUES(?,?,?)").bind(uid("evt"),b.ticket_id,status)
      ]);
      if(action==="complete")await env.DB.prepare("UPDATE bookings SET status='COMPLETED',completed_at=?,updated_at=? WHERE id=?").bind(now(),now(),prev.booking_id).run();
      return json({ok:true});
    }
    if(method==="GET"&&path==="/api/admin/services"){const r=await env.DB.prepare("SELECT * FROM services ORDER BY created_at DESC").all();return json({services:r.results});}
    if(method==="POST"&&path==="/api/admin/services"){
      const b=(await request.json()) as Row;
      if(!b.name||Number(b.price_satang)<0||!Number(b.duration_minutes))return json({error:"ข้อมูลบริการไม่ถูกต้อง"},400);
      if(b.id)await env.DB.prepare("UPDATE services SET name=?,description=?,price_satang=?,duration_minutes=?,is_free=?,is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(b.name,b.description||"",Number(b.price_satang),Number(b.duration_minutes),Number(b.price_satang)===0?1:0,Number(b.is_active),b.id).run();
      else await env.DB.prepare("INSERT INTO services(id,name,description,price_satang,duration_minutes,is_free,is_active) VALUES(?,?,?,?,?,?,?)").bind(uid("svc"),b.name,b.description||"",Number(b.price_satang),Number(b.duration_minutes),Number(b.price_satang)===0?1:0,Number(b.is_active??1)).run();
      return json({ok:true});
    }
    if(method==="GET"&&path==="/api/admin/bookings"){
      const r=await env.DB.prepare("SELECT b.*,c.tiktok_username,c.display_name,c.phone FROM bookings b JOIN customers c ON c.id=b.customer_id ORDER BY b.created_at DESC LIMIT 300").all();return json({bookings:r.results});
    }
    const bookingDetail=path.match(/^\/api\/admin\/bookings\/([^/]+)$/);
    if(method==="GET"&&bookingDetail){const r=await env.DB.prepare("SELECT b.*,c.tiktok_username,c.display_name,c.phone FROM bookings b JOIN customers c ON c.id=b.customer_id WHERE b.booking_no=?").bind(bookingDetail[1]).first();return r?json(r):json({error:"ไม่พบการจอง"},404);}
    const bookingCancel=path.match(/^\/api\/admin\/bookings\/([^/]+)\/cancel$/);
    if(method==="POST"&&bookingCancel){await env.DB.prepare("UPDATE bookings SET status='CANCELLED',cancelled_at=?,updated_at=? WHERE booking_no=? AND status NOT IN ('COMPLETED','CANCELLED')").bind(now(),now(),bookingCancel[1]).run();await env.DB.prepare("UPDATE queue_tickets SET status='CANCELLED' WHERE booking_id=(SELECT id FROM bookings WHERE booking_no=?) AND status IN ('WAITING','CALLED')").bind(bookingCancel[1]).run();return json({ok:true});}
    if(method==="GET"&&path==="/api/admin/payments"){
      const r=await env.DB.prepare("SELECT p.*,b.booking_no FROM payments p JOIN bookings b ON b.id=p.booking_id ORDER BY p.created_at DESC LIMIT 300").all();return json({payments:r.results});
    }
    const paymentVerify=path.match(/^\/api\/admin\/payments\/([^/]+)\/verify$/);
    if(method==="POST"&&paymentVerify){
      const p=await env.DB.prepare("SELECT * FROM payments WHERE id=?").bind(paymentVerify[1]).first<Row>();
      if(!p)return json({error:"ไม่พบรายการชำระเงิน"},404);
      try{const v=await checkStoredSlip(env,p);if(!v.valid){await env.DB.prepare("UPDATE payments SET status=?,rejection_reason=? WHERE id=?").bind(v.duplicate?"DUPLICATE":"REJECTED",v.duplicate?"สลิปซ้ำ":"ยอดไม่ตรง",p.id).run();return json({error:"สลิปไม่ผ่านการตรวจสอบ"},400);}await finalizePayment(env,p,v);return json({ok:true});}catch(e){return json({error:e instanceof Error?e.message:"ตรวจสลิปไม่สำเร็จ"},502);}
    }
    const slip=path.match(/^\/api\/admin\/slips\/([^/]+)$/);
    if(method==="GET"&&slip){const p=await env.DB.prepare("SELECT slip_object_key FROM payments WHERE id=?").bind(slip[1]).first<Row>();if(!p?.slip_object_key)return json({error:"ไม่พบสลิป"},404);const o=await env.ASSETS.get(p.slip_object_key);if(!o)return json({error:"ไม่พบไฟล์"},404);return new Response(o.body,{headers:{"content-type":o.httpMetadata?.contentType||"application/octet-stream","cache-control":"private, no-store"}});}
    if(method==="GET"&&path==="/api/admin/customers"){const r=await env.DB.prepare("SELECT c.*,COUNT(b.id) booking_count FROM customers c LEFT JOIN bookings b ON b.customer_id=c.id GROUP BY c.id ORDER BY c.created_at DESC LIMIT 500").all();return json({customers:r.results});}
    if(method==="GET"&&path==="/api/admin/promotions"){const r=await env.DB.prepare("SELECT * FROM promotions ORDER BY created_at DESC").all();return json({promotions:r.results});}
    if(method==="POST"&&path==="/api/admin/promotions"){
      const b=(await request.json()) as Row;if(!b.code||!Number(b.discount_value)||!["PERCENT","FIXED"].includes(b.discount_type))return json({error:"ข้อมูลโปรโมชั่นไม่ถูกต้อง"},400);
      await env.DB.prepare("INSERT INTO promotions(id,code,description,discount_type,discount_value) VALUES(?,?,?,?,?)").bind(uid("promo"),String(b.code).toUpperCase(),b.description||"",b.discount_type,Number(b.discount_value)).run();return json({ok:true});
    }
    const promo=path.match(/^\/api\/admin\/promotions\/([^/]+)$/);
    if(method==="POST"&&promo){const b=(await request.json()) as Row;await env.DB.prepare("UPDATE promotions SET is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(Number(b.is_active),promo[1]).run();return json({ok:true});}
    if(method==="GET"&&path==="/api/admin/settings"){const r=await env.DB.prepare("SELECT setting_key,setting_value FROM app_settings").all<Row>();return json({settings:Object.fromEntries(r.results.map(x=>[x.setting_key,x.setting_value]))});}
    if(method==="POST"&&path==="/api/admin/settings"){
      const b=(await request.json()) as Row;for(const [k,v] of Object.entries({promptpay_msisdn:b.promptpay_msisdn||"",shop_name:b.shop_name||"Q",shop_notice:b.shop_notice||""}))await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=CURRENT_TIMESTAMP").bind(k,String(v)).run();return json({ok:true});
    }
    if(method==="GET"&&path==="/api/admin/reports"){
      const [a,b,c,d]=await Promise.all([env.DB.prepare("SELECT COUNT(*) n FROM bookings").first<Row>(),env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE status='PAID'").first<Row>(),env.DB.prepare("SELECT COALESCE(SUM(amount_satang),0) n FROM payments WHERE status='PAID'").first<Row>(),env.DB.prepare("SELECT COUNT(*) n FROM queue_tickets WHERE status='COMPLETED'").first<Row>()]);
      const sv=await env.DB.prepare("SELECT service_name_snapshot,COUNT(*) count FROM bookings GROUP BY service_name_snapshot ORDER BY count DESC").all();return json({total_bookings:a?.n||0,paid_count:b?.n||0,revenue_satang:c?.n||0,completed:d?.n||0,services:sv.results});
    }
    if(method==="GET"&&path==="/api/admin/reports.csv"){
      const r=await env.DB.prepare("SELECT b.booking_no,c.tiktok_username,b.service_name_snapshot,b.price_satang,b.discount_satang,b.status,b.created_at,b.paid_at FROM bookings b JOIN customers c ON c.id=b.customer_id ORDER BY b.created_at DESC").all<Row>();
      const csv=["booking_no,tiktok_username,service,price_satang,discount_satang,status,created_at,paid_at",...r.results.map(x=>[x.booking_no,x.tiktok_username,x.service_name_snapshot,x.price_satang,x.discount_satang,x.status,x.created_at,x.paid_at].map(v=>'"'+String(v??"").replaceAll('"','""')+'"').join(","))].join("\r\n");
      return new Response("\uFEFF"+csv,{headers:{"content-type":"text/csv; charset=utf-8","content-disposition":"attachment; filename=q-report.csv"}});
    }
  }
  return json({ error: "not_found" },404);
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try { return await handle(request,env); }
    catch (error) {
      console.error("Q worker error",error);
      return json({ error: error instanceof Error ? error.message : "internal_error" },500);
    }
  }
};
