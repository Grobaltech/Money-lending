import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { requestToPay, transfer, getStatus } from './momo.js';
import { sendSms } from './sms.js';
import { manualRoutes } from './manual.js';

// UMRA cap: 2.8% per month on principal (Legal Notice No. 21 of 2024). Re-check before launch.
const MAX_MONTHLY_RATE = 2.8;
const OPEN = ['pending', 'approved', 'disbursed', 'overdue'];

const db = env => createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const hdr = env => ({
  'Content-Type': 'application/json', 'Access-Control-Allow-Origin': env.WEB_ORIGIN,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains', 'Cache-Control': 'no-store',
});
const json = (env, body, status = 200) => new Response(JSON.stringify(body), { status, headers: hdr(env) });

async function getUser(req, env) {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '');
  if (!token) return null;
  const { data, error } = await db(env).auth.getUser(token);
  return error ? null : data.user;
}
async function getStaff(req, env, roles) {
  const u = await getUser(req, env);
  if (!u) return null;
  const { data: p } = await db(env).from('profiles').select('role,branch_id,active').eq('id', u.id).single();
  return p && p.active && (roles ? roles.includes(p.role) : p.role !== 'customer') ? { ...u, role: p.role, branch_id: p.branch_id } : null;
}
async function notify(env, sb, userId, phone, title, body) {
  await sb.from('notifications').insert({ user_id: userId, title, body });
  if (phone) await sendSms(env, phone, `${title}: ${body}`);
}
const ugx = n => 'UGX ' + Number(n).toLocaleString('en-UG');

// ---------- KYC ----------
const kycSchema = z.object({ nin: z.string().regex(/^[A-Z0-9]{14}$/), fullName: z.string().min(3).max(100),
  idPath: z.string(), selfiePath: z.string() });

async function kycSubmit(req, env) {
  const user = await getUser(req, env);
  if (!user) return json(env, { error: 'Sign in required' }, 401);
  const b = kycSchema.safeParse(await req.json().catch(() => null));
  if (!b.success) return json(env, { error: 'Check your NIN (14 characters) and name' }, 400);
  const { nin, fullName, idPath, selfiePath } = b.data;
  if (!idPath.startsWith(user.id + '/') || !selfiePath.startsWith(user.id + '/')) return json(env, { error: 'Invalid files' }, 400);
  const sb = db(env);
  const { data: dup } = await sb.from('kyc_submissions').select('id').eq('user_id', user.id).eq('status', 'pending').limit(1);
  if (dup?.length) return json(env, { error: 'Already submitted, awaiting review' }, 409);
  const { error } = await sb.from('kyc_submissions').insert({ user_id: user.id, nin, full_name: fullName, id_path: idPath, selfie_path: selfiePath });
  return error ? json(env, { error: 'Could not save' }, 500) : json(env, { ok: true }, 201);
}

async function adminQueue(req, env) {
  if (!(await getStaff(req, env, ['manager', 'super_admin']))) return json(env, { error: 'Forbidden' }, 403);
  const sb = db(env);
  const { data: kyc } = await sb.from('kyc_submissions').select('*').eq('status', 'pending').order('created_at').limit(50);
  for (const k of kyc || []) {
    k.id_url = (await sb.storage.from('kyc').createSignedUrl(k.id_path, 300)).data?.signedUrl;
    k.selfie_url = (await sb.storage.from('kyc').createSignedUrl(k.selfie_path, 300)).data?.signedUrl;
  }
  const { data: loans } = await sb.from('loans').select('id,user_id,principal,total_due,due_date').eq('status', 'pending').order('created_at').limit(50);
  return json(env, { kyc: kyc || [], loans: loans || [] });
}

async function kycReview(req, env, id) {
  const staff = await getStaff(req, env, ['manager', 'super_admin']);
  if (!staff) return json(env, { error: 'Forbidden' }, 403);
  const b = z.object({ decision: z.enum(['approve', 'reject']) }).safeParse(await req.json().catch(() => null));
  if (!b.success) return json(env, { error: 'Invalid request' }, 400);
  const sb = db(env);
  const status = b.data.decision === 'approve' ? 'approved' : 'rejected';
  const { data: k } = await sb.from('kyc_submissions').update({ status, reviewed_by: staff.id, reviewed_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'pending').select().single();
  if (!k) return json(env, { error: 'Not pending' }, 409);
  if (status === 'approved') {
    const { error } = await sb.from('profiles').update({ kyc_verified: true, full_name: k.full_name, national_id: k.nin }).eq('id', k.user_id);
    if (error) { // e.g. NIN already used on another account
      await sb.from('kyc_submissions').update({ status: 'pending' }).eq('id', id);
      return json(env, { error: 'This NIN is already linked to another account' }, 409);
    }
  }
  const { data: u } = await sb.auth.admin.getUserById(k.user_id);
  await notify(env, sb, k.user_id, u?.user?.phone, 'Identity check',
    status === 'approved' ? 'Your identity is verified. You can now apply for a loan.' : 'We could not verify your ID. Please resubmit clear photos.');
  await sb.from('audit_log').insert({ actor: staff.id, action: 'kyc.' + status, detail: { kyc: id } });
  return json(env, { ok: true });
}

// ---------- Loans ----------
const applySchema = z.object({ productId: z.string().uuid(), amount: z.number().positive() });

async function applyForLoan(req, env) {
  if (env.MANUAL_ONLY === 'true') return json(env, { error: 'Applications are taken at a branch' }, 403);
  const user = await getUser(req, env);
  if (!user) return json(env, { error: 'Sign in required' }, 401);
  const body = applySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return json(env, { error: 'Invalid request' }, 400);
  const { productId, amount } = body.data;
  const sb = db(env);
  const { data: profile } = await sb.from('profiles').select('kyc_verified').eq('id', user.id).single();
  if (!profile?.kyc_verified) return json(env, { error: 'Verify your identity before borrowing' }, 403);
  const { data: open } = await sb.from('loans').select('id').eq('user_id', user.id).in('status', OPEN).limit(1);
  if (open?.length) return json(env, { error: 'Repay your current loan first' }, 409);
  const { data: p } = await sb.from('loan_products').select('*').eq('id', productId).eq('active', true).single();
  if (!p || amount < p.min_amount || amount > p.max_amount) return json(env, { error: 'Amount outside product limits' }, 400);
  if (p.fee_pct > MAX_MONTHLY_RATE * p.term_days / 30) return json(env, { error: 'Product pricing exceeds the legal cap' }, 500);
  const fee = Math.round(amount * p.fee_pct / 100);
  const due = new Date(Date.now() + p.term_days * 864e5).toISOString().slice(0, 10);
  const { data: loan, error } = await sb.from('loans').insert({
    user_id: user.id, product_id: p.id, principal: amount, fee, total_due: amount + fee, due_date: due }).select().single();
  if (error) return json(env, { error: 'Could not save application' }, 500);
  await sb.from('audit_log').insert({ actor: user.id, action: 'loan.apply', detail: { loan: loan.id } });
  return json(env, loan, 201);
}

// Approve (and pay out) or reject. The pending->approved flip is atomic so a double click can never pay twice.
async function loanDecide(req, env, id) {
  if (env.MANUAL_ONLY === 'true') return json(env, { error: 'Use the branch desk workflow' }, 403);
  const staff = await getStaff(req, env, ['manager', 'super_admin']);
  if (!staff) return json(env, { error: 'Forbidden' }, 403);
  const b = z.object({ decision: z.enum(['approve', 'reject']) }).safeParse(await req.json().catch(() => null));
  if (!b.success) return json(env, { error: 'Invalid request' }, 400);
  const sb = db(env);
  if (b.data.decision === 'reject') {
    const { data: l } = await sb.from('loans').update({ status: 'rejected' }).eq('id', id).eq('status', 'pending').select().single();
    if (!l) return json(env, { error: 'Not pending' }, 409);
    const { data: u } = await sb.auth.admin.getUserById(l.user_id);
    await notify(env, sb, l.user_id, u?.user?.phone, 'Loan update', 'Sorry, your loan application was not approved.');
    return json(env, { ok: true });
  }
  const { data: loan } = await sb.from('loans').update({ status: 'approved' }).eq('id', id).eq('status', 'pending').select().single();
  if (!loan) return json(env, { error: 'Not pending' }, 409);
  const { data: u } = await sb.auth.admin.getUserById(loan.user_id);
  const phone = u?.user?.phone;
  const ref = crypto.randomUUID();
  try {
    await sb.from('payments').insert({ loan_id: id, direction: 'disburse', amount: loan.principal, phone, provider_ref: ref });
    await transfer(env, { ref, amount: loan.principal, phone, externalId: id, callback: `${env.API_URL}/api/momo/callback/${ref}` });
  } catch {
    await sb.from('payments').update({ status: 'failed' }).eq('provider_ref', ref);
    await sb.from('loans').update({ status: 'pending' }).eq('id', id);
    return json(env, { error: 'Payout could not be started. Loan is back in the queue.' }, 502);
  }
  await sb.from('audit_log').insert({ actor: staff.id, action: 'loan.approve', detail: { loan: id } });
  return json(env, { ok: true });
}

// ---------- Repayment ----------
async function collect(req, env) {
  if (env.MANUAL_ONLY === 'true') return json(env, { error: 'Pay at a branch or to the number we gave you' }, 403);
  const user = await getUser(req, env);
  if (!user) return json(env, { error: 'Sign in required' }, 401);
  const b = z.object({ loanId: z.string().uuid() }).safeParse(await req.json().catch(() => null));
  if (!b.success || !user.phone) return json(env, { error: 'Invalid request' }, 400);
  const sb = db(env);
  const { data: loan } = await sb.from('loans').select('*').eq('id', b.data.loanId).eq('user_id', user.id).in('status', ['disbursed', 'overdue']).single();
  if (!loan) return json(env, { error: 'Loan not found' }, 404);
  const { data: paid } = await sb.from('repayments').select('amount').eq('loan_id', loan.id);
  const remaining = loan.total_due - (paid || []).reduce((s, r) => s + Number(r.amount), 0);
  if (remaining <= 0) return json(env, { error: 'Nothing to pay' }, 400);
  const since = new Date(Date.now() - 10 * 60e3).toISOString();
  const { data: recent } = await sb.from('payments').select('id').eq('loan_id', loan.id).eq('direction', 'collect').eq('status', 'pending').gt('created_at', since).limit(1);
  if (recent?.length) return json(env, { error: 'A payment prompt is already open. Check your phone.' }, 409);
  const ref = crypto.randomUUID();
  await sb.from('payments').insert({ loan_id: loan.id, direction: 'collect', amount: remaining, phone: user.phone, provider_ref: ref });
  try {
    await requestToPay(env, { ref, amount: remaining, phone: user.phone, externalId: loan.id, callback: `${env.API_URL}/api/momo/callback/${ref}` });
  } catch {
    await sb.from('payments').update({ status: 'failed' }).eq('provider_ref', ref);
    return json(env, { error: 'Could not start payment' }, 502);
  }
  return json(env, { message: `Approve the ${ugx(remaining)} prompt on your phone.` });
}

// MTN calls this when a payment finishes. The body is ignored; the real status is pulled from MTN.
async function momoCallback(req, env, ref) {
  const sb = db(env);
  const { data: pay } = await sb.from('payments').select('*').eq('provider_ref', ref).eq('status', 'pending').single();
  if (!pay) return new Response(null, { status: 200 });
  let s;
  try { s = await getStatus(env, pay.direction, ref); } catch { return new Response(null, { status: 500 }); } // MTN retries
  if (!['SUCCESSFUL', 'FAILED'].includes(s.status)) return new Response(null, { status: 200 });
  const status = s.status === 'SUCCESSFUL' ? 'successful' : 'failed';
  const { data: won } = await sb.from('payments').update({ status, provider_txn: s.financialTransactionId || null })
    .eq('id', pay.id).eq('status', 'pending').select().single();
  if (!won) return new Response(null, { status: 200 }); // already handled
  const { data: loan } = await sb.from('loans').select('*').eq('id', pay.loan_id).single();

  if (pay.direction === 'collect' && status === 'successful') {
    await sb.from('repayments').insert({ loan_id: loan.id, amount: pay.amount, provider_ref: s.financialTransactionId || ref });
    const { data: all } = await sb.from('repayments').select('amount').eq('loan_id', loan.id);
    const paid = all.reduce((t, r) => t + Number(r.amount), 0);
    if (paid >= loan.total_due) await sb.from('loans').update({ status: 'repaid' }).eq('id', loan.id);
    await notify(env, sb, loan.user_id, pay.phone, 'Payment received', `We received ${ugx(pay.amount)}. ${paid >= loan.total_due ? 'Your loan is fully repaid. Thank you!' : 'Thank you.'}`);
  } else if (pay.direction === 'disburse' && status === 'successful') {
    await sb.from('loans').update({ status: 'disbursed' }).eq('id', loan.id);
    await notify(env, sb, loan.user_id, pay.phone, 'Loan sent', `${ugx(pay.amount)} has been sent to your mobile money. Repay ${ugx(loan.total_due)} by ${loan.due_date}.`);
  } else if (pay.direction === 'disburse') {
    await sb.from('loans').update({ status: 'pending' }).eq('id', loan.id);
  } else {
    await notify(env, sb, loan.user_id, null, 'Payment not completed', 'Your repayment was not completed. You can try again.');
  }
  return new Response(null, { status: 200 });
}

const manual = manualRoutes({ db, json, getStaff, notify, ugx, MAX_RATE: MAX_MONTHLY_RATE });
const routes = [
  ['GET', /^\/api\/health$/, (req, env) => json(env, { ok: true })],
  ['POST', /^\/api\/kyc\/submit$/, kycSubmit],
  ['GET', /^\/api\/admin\/queue$/, adminQueue],
  ['POST', /^\/api\/admin\/kyc\/([0-9a-f-]{36})\/review$/, kycReview],
  ['POST', /^\/api\/admin\/loans\/([0-9a-f-]{36})\/decide$/, loanDecide],
  ['POST', /^\/api\/loans\/apply$/, applyForLoan],
  ['POST', /^\/api\/momo\/collect$/, collect],
  ['POST|PUT', /^\/api\/momo\/callback\/([0-9a-f-]{36})$/, momoCallback],
];

routes.push(...manual.routes);
export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(manual.markOverdue(env)); },
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: hdr(env) });
    const { pathname } = new URL(req.url);
    // Rate limiting: add a Cloudflare WAF rate-limiting rule for /api/* in the dashboard.
    for (const [m, re, handler] of routes) {
      const x = re.exec(pathname);
      if (x && m.split('|').includes(req.method)) {
        return handler(req, env, ...x.slice(1));
      }
    }
    return json(env, { error: 'Not found' }, 404);
  },
};

