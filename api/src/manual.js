// Staff-run lending workflow:
// secretary/cashier capture form -> loans officer inspects + reports -> manager approves -> cashier/manager pays out.
import { z } from 'zod';

const PERMS = {
  secretary: ['loan.capture', 'loan.view', 'doc.upload'],
  cashier: ['loan.capture', 'loan.view', 'loan.disburse', 'repay.record', 'doc.upload'],
  loans_officer: ['loan.view', 'loan.inspect', 'doc.upload'],
  manager: ['loan.view', 'loan.assign', 'loan.approve', 'loan.disburse', 'repay.record', 'report.view', 'doc.upload'],
  director: ['loan.view', 'report.view'],
  super_admin: ['*'],
};
const ALL_BRANCHES = ['super_admin', 'director'];
const OPEN = ['pending', 'inspecting', 'inspected', 'approved', 'disbursed', 'overdue'];
const uuid = z.string().uuid();
const method = z.enum(['cash', 'mobile_money', 'bank', 'other']);
const phone = z.string().regex(/^\+256\d{9}$/);
const nin = z.string().regex(/^[A-Z0-9]{14}$/);
const txt = (min, max) => z.string().trim().min(min).max(max);

const formSchema = z.object({
  applicant: z.object({ fullName: txt(3, 100), phone, nin, dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    gender: z.enum(['female', 'male', 'other']), address: txt(3, 200), occupation: txt(2, 100),
    employer: z.string().max(100).optional(), monthlyIncome: z.number().int().nonnegative() }),
  nextOfKin: z.object({ name: txt(3, 100), phone, relation: txt(2, 50) }),
  guarantor: z.object({ name: txt(3, 100), phone, nin }).optional(),
  loan: z.object({ productId: uuid, amount: z.number().int().positive(), purpose: txt(3, 200), repaymentSource: txt(3, 200) }),
  collateral: z.string().max(300).optional(),
});
const inspectionSchema = z.object({
  contactedAt: z.string().datetime(), visitedAt: z.string().datetime(), visitLocation: txt(3, 200),
  idVerified: z.boolean(), residenceVerified: z.boolean(), incomeVerified: z.boolean(), guarantorContacted: z.boolean(),
  estimatedIncome: z.number().int().nonnegative(), findings: txt(10, 2000),
  recommendation: z.enum(['approve', 'reject']), recommendedAmount: z.number().int().positive().optional(),
});
const decideSchema = z.object({ decision: z.enum(['approve', 'reject']), reason: z.string().max(300).optional(), amount: z.number().int().positive().optional() });
const disburseSchema = z.object({ method, reference: z.string().max(100).optional() });
const repaySchema = z.object({ amount: z.number().int().positive(), method, reference: z.string().max(100).optional(), note: z.string().max(300).optional(), receipt: uuid });
const teamSchema = z.object({ phone, fullName: txt(3, 100), branchId: uuid.optional(),
  role: z.enum(['director', 'manager', 'loans_officer', 'cashier', 'secretary', 'super_admin']) })
  .refine(t => ALL_BRANCHES.includes(t.role) || t.branchId, { message: 'branch required' });

export function manualRoutes({ db, json, getStaff, notify, ugx, MAX_RATE }) {
  const forbidden = env => json(env, { error: 'Not allowed for your role or branch' }, 403);
  async function guard(req, env, perm, needBranch = true) {
    const s = await getStaff(req, env);
    const ok = s && PERMS[s.role]?.some(p => p === '*' || p === perm);
    if (!ok || (needBranch && !s.branch_id && !ALL_BRANCHES.includes(s.role))) return [null, forbidden(env)];
    return [s, null];
  }
  const visible = (s, row) => ALL_BRANCHES.includes(s.role) || row.branch_id == null || row.branch_id === s.branch_id;
  const mayView = (s, l) => s.role === 'secretary' ? l.created_by === s.id
    : s.role === 'loans_officer' ? (l.inspector_id === s.id || l.status === 'pending') : true;
  const audit = (sb, s, action, detail) => sb.from('audit_log').insert({ actor: s.id, action, detail });
  const parse = async (req, schema) => schema.safeParse(await req.json().catch(() => null));
  const bad = (env, m = 'Invalid request') => json(env, { error: m }, 400);
  const phoneOf = async (sb, id) => (await sb.from('profiles').select('phone').eq('id', id).single()).data?.phone;
  async function paidMap(sb, ids) {
    const m = {};
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await sb.from('repayments').select('loan_id,amount').in('loan_id', ids.slice(i, i + 200));
      for (const r of data || []) m[r.loan_id] = (m[r.loan_id] || 0) + Number(r.amount);
    }
    return m;
  }

  // 1. Secretary or cashier captures the application form.
  async function capture(req, env) {
    const [s, deny] = await guard(req, env, 'loan.capture'); if (deny) return deny;
    if (!s.branch_id) return bad(env, 'Your account has no branch');
    const b = await parse(req, formSchema); if (!b.success) return bad(env, 'Please complete all required fields correctly');
    const { applicant: a, nextOfKin, guarantor, loan: l, collateral } = b.data, sb = db(env);
    const age = (Date.now() - new Date(a.dob)) / 31557600000;
    if (!(age >= 18 && age < 100)) return bad(env, 'The applicant must be 18 or older');
    const digits = a.phone.slice(1);
    const [{ data: byPhone }, { data: byNin }] = await Promise.all([
      sb.from('profiles').select('id,role,national_id,branch_id,kyc_verified').eq('phone', digits).maybeSingle(),
      sb.from('profiles').select('id,phone').eq('national_id', a.nin).maybeSingle()]);
    if (byPhone && byPhone.role !== 'customer') return json(env, { error: 'This phone belongs to a staff account' }, 409);
    if (byNin && byNin.phone !== digits) return json(env, { error: 'This NIN is registered to a different phone number' }, 409);
    if (byPhone?.national_id && byPhone.national_id !== a.nin) return json(env, { error: 'This phone is registered with a different NIN' }, 409);
    let userId = byPhone?.id;
    if (!userId) {
      const { data, error } = await sb.auth.admin.createUser({ phone: a.phone, phone_confirm: true });
      if (error) return json(env, { error: 'Could not register the applicant' }, 500);
      userId = data.user.id;
    }
    await sb.from('profiles').update({ national_id: a.nin, branch_id: byPhone?.branch_id ?? s.branch_id,
      ...(byPhone?.kyc_verified ? {} : { full_name: a.fullName }) }).eq('id', userId);
    const { data: open } = await sb.from('loans').select('id').eq('user_id', userId).in('status', OPEN).limit(1);
    if (open?.length) return json(env, { error: 'This applicant already has an unfinished loan' }, 409);
    const { data: p } = await sb.from('loan_products').select('*').eq('id', l.productId).eq('active', true).single();
    if (!p || l.amount < p.min_amount || l.amount > p.max_amount) return bad(env, 'Amount outside product limits');
    if (p.fee_pct > MAX_RATE * p.term_days / 30) return json(env, { error: 'Product pricing exceeds the legal cap' }, 500);
    const fee = Math.round(l.amount * p.fee_pct / 100);
    const due = new Date(Date.now() + p.term_days * 864e5).toISOString().slice(0, 10); // reset at payout
    const { data: loan, error } = await sb.from('loans').insert({ user_id: userId, product_id: p.id, principal: l.amount, fee,
      total_due: l.amount + fee, due_date: due, branch_id: s.branch_id, channel: 'manual', created_by: s.id }).select().single();
    if (error) return json(env, { error: 'Could not save' }, 500);
    const form = { applicant: a, nextOfKin, guarantor: guarantor || null, collateral: collateral || null, purpose: l.purpose, repaymentSource: l.repaymentSource };
    const { error: fe } = await sb.from('loan_forms').insert({ loan_id: loan.id, form });
    if (fe) { await sb.from('loans').delete().eq('id', loan.id); return json(env, { error: 'Could not save the form' }, 500); }
    await audit(sb, s, 'loan.capture', { loan: loan.id });
    await notify(env, sb, userId, digits, 'Application received', `We received your loan application of ${ugx(l.amount)}. A loans officer will contact you.`);
    return json(env, { id: loan.id }, 201);
  }

  // 2. Manager assigns a loans officer, or a loans officer takes an unassigned application.
  async function assign(req, env, id) {
    const s = await getStaff(req, env);
    const isOfficer = s?.role === 'loans_officer', isMgr = s && PERMS[s.role]?.some(p => p === '*' || p === 'loan.assign');
    if (!s || !(isOfficer || isMgr) || (!s.branch_id && !ALL_BRANCHES.includes(s.role))) return forbidden(env);
    const b = await parse(req, z.object({ officerId: uuid.optional() })), sb = db(env);
    const { data: loan } = await sb.from('loans').select('*').eq('id', id).single();
    if (!loan || !visible(s, loan)) return json(env, { error: 'Loan not found' }, 404);
    let target = s.id;
    if (!isOfficer) {
      if (!b.success || !b.data.officerId) return bad(env, 'Choose a loans officer');
      const { data: o } = await sb.from('profiles').select('id,role,branch_id').eq('id', b.data.officerId).single();
      if (!o || o.role !== 'loans_officer' || (loan.branch_id && o.branch_id !== loan.branch_id)) return bad(env, 'Pick a loans officer from this branch');
      target = o.id;
    }
    const { data: done } = await sb.from('loans').update({ status: 'inspecting', inspector_id: target })
      .eq('id', id).in('status', isOfficer ? ['pending'] : ['pending', 'inspecting']).select().single();
    if (!done) return json(env, { error: 'Already assigned' }, 409);
    await audit(sb, s, 'loan.assign', { loan: id, officer: target });
    if (target !== s.id) await sb.from('notifications').insert({ user_id: target, title: 'New inspection', body: `An application of ${ugx(loan.principal)} was assigned to you.` });
    if (loan.status === 'pending') await notify(env, sb, loan.user_id, await phoneOf(sb, loan.user_id), 'Loan application', 'A loans officer has been assigned and will contact you soon.');
    return json(env, { ok: true });
  }

  // 3. Loans officer files the inspection report.
  async function submitInspection(req, env, id) {
    const [s, deny] = await guard(req, env, 'loan.inspect'); if (deny) return deny;
    const b = await parse(req, inspectionSchema); if (!b.success) return bad(env, 'Complete every field of the report');
    const r = b.data, sb = db(env);
    const { data: loan } = await sb.from('loans').select('*').eq('id', id).single();
    if (!loan || loan.inspector_id !== s.id) return json(env, { error: 'This application is not assigned to you' }, 403);
    if (new Date(r.visitedAt) > Date.now() + 6e4) return bad(env, 'Visit date cannot be in the future');
    if (r.recommendedAmount && r.recommendedAmount > loan.principal) return bad(env, 'Recommended amount cannot exceed the amount requested');
    if (r.recommendation === 'approve' && !r.idVerified) return bad(env, 'You cannot recommend approval without verifying the National ID');
    const { data: done } = await sb.from('loans').update({ status: 'inspected' }).eq('id', id).eq('status', 'inspecting').select().single();
    if (!done) return json(env, { error: 'Report already filed' }, 409);
    const { error } = await sb.from('inspections').insert({ loan_id: id, officer_id: s.id, contacted_at: r.contactedAt, visited_at: r.visitedAt,
      visit_location: r.visitLocation, id_verified: r.idVerified, residence_verified: r.residenceVerified, income_verified: r.incomeVerified,
      guarantor_contacted: r.guarantorContacted, estimated_income: r.estimatedIncome, findings: r.findings,
      recommendation: r.recommendation, recommended_amount: r.recommendedAmount ?? null });
    if (error) { await sb.from('loans').update({ status: 'inspecting' }).eq('id', id); return json(env, { error: 'Could not save the report' }, 500); }
    if (r.idVerified) await sb.from('profiles').update({ kyc_verified: true }).eq('id', loan.user_id);
    await audit(sb, s, 'loan.inspect', { loan: id, recommendation: r.recommendation });
    const { data: mgrs } = await sb.from('profiles').select('id').eq('role', 'manager').eq('branch_id', loan.branch_id);
    if (mgrs?.length) await sb.from('notifications').insert(mgrs.map(m => ({ user_id: m.id, title: 'Inspection report in', body: `An application of ${ugx(loan.principal)} is ready for review.` })));
    return json(env, { ok: true });
  }

  // 4. Manager approves (optionally for a lower amount) or rejects. Capturer and inspector can never decide.
  async function decide(req, env, id) {
    const [s, deny] = await guard(req, env, 'loan.approve'); if (deny) return deny;
    const b = await parse(req, decideSchema); if (!b.success) return bad(env);
    const { decision, reason } = b.data, sb = db(env);
    if (decision === 'reject' && !reason) return bad(env, 'Give a reason for rejecting');
    const { data: loan } = await sb.from('loans').select('*, loan_products(min_amount,fee_pct)').eq('id', id).single();
    if (!loan || !visible(s, loan)) return json(env, { error: 'Loan not found' }, 404);
    if (loan.created_by === s.id || loan.inspector_id === s.id) return json(env, { error: 'Whoever captured or inspected this application cannot decide it' }, 403);
    let patch, allowed;
    if (decision === 'reject') { patch = { status: 'rejected' }; allowed = ['pending', 'inspecting', 'inspected']; }
    else {
      const { data: ins } = await sb.from('inspections').select('*').eq('loan_id', id).maybeSingle();
      if (!ins) return json(env, { error: 'An inspection report is required before approval' }, 409);
      if (!ins.id_verified) return json(env, { error: 'The inspector did not verify the National ID' }, 409);
      const { count: idDocs } = await sb.from('loan_documents').select('id', { count: 'exact', head: true }).eq('loan_id', id).eq('kind', 'national_id');
      if (!idDocs) return json(env, { error: 'Attach a photo of the National ID before approval' }, 409);
      if (ins.recommendation === 'reject' && !reason) return bad(env, 'The inspector recommended rejection. Give your reason for overriding.');
      const amount = b.data.amount ?? ins.recommended_amount ?? loan.principal;
      if (amount > loan.principal || amount < loan.loan_products.min_amount) return bad(env, 'Amount must be between the product minimum and the amount requested');
      const fee = Math.round(amount * loan.loan_products.fee_pct / 100);
      patch = { status: 'approved', principal: amount, fee, total_due: amount + fee }; allowed = ['inspected'];
    }
    const { data: done } = await sb.from('loans').update({ ...patch, approved_by: s.id, decision_note: reason || null }).eq('id', id).in('status', allowed).select().single();
    if (!done) return json(env, { error: 'This application is not at the approval stage' }, 409);
    await audit(sb, s, 'loan.' + patch.status, { loan: id });
    await notify(env, sb, loan.user_id, await phoneOf(sb, loan.user_id), 'Loan update',
      patch.status === 'approved' ? `Your loan of ${ugx(patch.principal)} is approved. Please visit the branch to receive it.` : 'Sorry, your loan application was not approved.');
    return json(env, { ok: true });
  }

  // 5. Cashier or manager hands over the money and records it. Due date starts from this day.
  async function disburse(req, env, id) {
    const [s, deny] = await guard(req, env, 'loan.disburse'); if (deny) return deny;
    const b = await parse(req, disburseSchema); if (!b.success) return bad(env);
    if (b.data.method !== 'cash' && !b.data.reference) return bad(env, 'Enter the transaction reference');
    const sb = db(env);
    const { data: loan } = await sb.from('loans').select('*, loan_products(term_days)').eq('id', id).single();
    if (!loan || !visible(s, loan)) return json(env, { error: 'Loan not found' }, 404);
    const due = new Date(Date.now() + loan.loan_products.term_days * 864e5).toISOString().slice(0, 10);
    const { data: done } = await sb.from('loans').update({ status: 'disbursed', disbursed_by: s.id, disbursed_at: new Date().toISOString(),
      disbursement_method: b.data.method, disbursement_ref: b.data.reference || null, due_date: due }).eq('id', id).eq('status', 'approved').select().single();
    if (!done) return json(env, { error: 'Loan is not awaiting payout' }, 409);
    await audit(sb, s, 'loan.disburse', { loan: id, method: b.data.method });
    await notify(env, sb, loan.user_id, await phoneOf(sb, loan.user_id), 'Loan paid out', `${ugx(loan.principal)} has been paid to you. Repay ${ugx(loan.total_due)} by ${due}.`);
    return json(env, { ok: true, due });
  }

  // 6. Record repayments received at the counter. `receipt` blocks double submits.
  async function recordRepayment(req, env, id) {
    const [s, deny] = await guard(req, env, 'repay.record'); if (deny) return deny;
    const b = await parse(req, repaySchema); if (!b.success) return bad(env);
    const { amount, receipt, reference, note } = b.data, sb = db(env);
    if (b.data.method !== 'cash' && !reference) return bad(env, 'Enter the transaction reference');
    const { data: loan } = await sb.from('loans').select('*').eq('id', id).in('status', ['disbursed', 'overdue']).single();
    if (!loan || !visible(s, loan)) return json(env, { error: 'Loan not found' }, 404);
    const remaining = loan.total_due - ((await paidMap(sb, [id]))[id] || 0);
    if (amount > remaining) return bad(env, `Amount is more than the balance (${ugx(remaining)})`);
    const { error } = await sb.from('repayments').insert({ loan_id: id, amount, provider_ref: receipt, method: b.data.method,
      recorded_by: s.id, branch_id: s.branch_id, note: [reference, note].filter(Boolean).join(' | ') || null });
    if (error) return json(env, { error: error.code === '23505' ? 'Already recorded' : 'Could not save' }, error.code === '23505' ? 409 : 500);
    const left = remaining - amount;
    if (left === 0) await sb.from('loans').update({ status: 'repaid' }).eq('id', id);
    await audit(sb, s, 'repay.record', { loan: id, amount });
    await notify(env, sb, loan.user_id, await phoneOf(sb, loan.user_id), 'Payment received',
      `We received ${ugx(amount)}. ${left === 0 ? 'Your loan is fully repaid. Thank you!' : 'Balance: ' + ugx(left)}`);
    return json(env, { ok: true, balance: left });
  }

  async function listLoans(req, env) {
    const [s, deny] = await guard(req, env, 'loan.view'); if (deny) return deny;
    const st = new URL(req.url).searchParams.get('status'), sb = db(env);
    let qb = sb.from('loans').select('*, profiles(full_name,phone)').order('created_at', { ascending: false }).limit(100);
    qb = [...OPEN, 'repaid', 'rejected'].includes(st) ? qb.eq('status', st) : qb.in('status', OPEN);
    if (s.role === 'secretary') qb = qb.eq('created_by', s.id);
    else if (s.role === 'loans_officer') qb = qb.or(`inspector_id.eq.${s.id},and(status.eq.pending,branch_id.eq.${s.branch_id})`);
    else if (!ALL_BRANCHES.includes(s.role)) qb = qb.or(`branch_id.eq.${s.branch_id},branch_id.is.null`);
    const { data } = await qb, paid = await paidMap(sb, (data || []).map(l => l.id));
    return json(env, (data || []).map(l => ({ ...l, paid: paid[l.id] || 0 })));
  }

  async function getLoan(req, env, id) {
    const [s, deny] = await guard(req, env, 'loan.view'); if (deny) return deny;
    const sb = db(env);
    const { data: loan } = await sb.from('loans').select('*, profiles(full_name,phone,national_id,kyc_verified)').eq('id', id).single();
    if (!loan || !visible(s, loan) || !mayView(s, loan)) return json(env, { error: 'Loan not found' }, 404);
    const [{ data: f }, { data: inspection }] = await Promise.all([
      sb.from('loan_forms').select('form').eq('loan_id', id).maybeSingle(),
      sb.from('inspections').select('*').eq('loan_id', id).maybeSingle()]);
    return json(env, { loan, form: f?.form, inspection, paid: (await paidMap(sb, [id]))[id] || 0 });
  }

  async function listOfficers(req, env) {
    const [s, deny] = await guard(req, env, 'loan.assign'); if (deny) return deny;
    let qb = db(env).from('profiles').select('id,full_name').eq('role', 'loans_officer');
    if (!ALL_BRANCHES.includes(s.role)) qb = qb.eq('branch_id', s.branch_id);
    return json(env, (await qb).data || []);
  }

  async function report(req, env) {
    const [s, deny] = await guard(req, env, 'report.view'); if (deny) return deny;
    const sb = db(env), u = new URL(req.url);
    let qb = sb.from('loans').select('id,branch_id,principal,fee,total_due,status').in('status', ['disbursed', 'overdue', 'repaid']).limit(5000);
    if (!ALL_BRANCHES.includes(s.role)) qb = qb.eq('branch_id', s.branch_id);
    if (u.searchParams.get('from')) qb = qb.gte('disbursed_at', u.searchParams.get('from'));
    if (u.searchParams.get('to')) qb = qb.lte('disbursed_at', u.searchParams.get('to') + 'T23:59:59Z');
    const { data: loans } = await qb, paid = await paidMap(sb, (loans || []).map(l => l.id));
    const r = { loans: 0, disbursed: 0, expectedFees: 0, collected: 0, outstanding: 0, overdueLoans: 0, overdueOutstanding: 0 };
    for (const l of loans || []) {
      const p = paid[l.id] || 0, owed = l.status === 'repaid' ? 0 : l.total_due - p;
      r.loans++; r.disbursed += Number(l.principal); r.expectedFees += Number(l.fee); r.collected += p; r.outstanding += owed;
      if (l.status === 'overdue') { r.overdueLoans++; r.overdueOutstanding += owed; }
    }
    r.portfolioAtRisk = r.outstanding ? Math.round(r.overdueOutstanding / r.outstanding * 1000) / 10 : 0;
    return json(env, r);
  }

  async function listBranches(req, env) {
    const [, deny] = await guard(req, env, 'loan.view', false); if (deny) return deny;
    return json(env, (await db(env).from('branches').select('*').order('name')).data || []);
  }
  async function addBranch(req, env) {
    const [s, deny] = await guard(req, env, 'team.manage', false); if (deny) return deny;
    const b = await parse(req, z.object({ name: txt(2, 80), county: z.string().max(80).optional() })); if (!b.success) return bad(env);
    const sb = db(env), { data } = await sb.from('branches').insert(b.data).select().single();
    await audit(sb, s, 'branch.add', { branch: data?.id });
    return json(env, data, 201);
  }
  async function addTeam(req, env) {
    const [s, deny] = await guard(req, env, 'team.manage', false); if (deny) return deny;
    const b = await parse(req, teamSchema); if (!b.success) return bad(env, 'Check phone, name, role and branch');
    const sb = db(env);
    let { data: p } = await sb.from('profiles').select('id').eq('phone', b.data.phone.slice(1)).maybeSingle();
    if (!p) { const { data } = await sb.auth.admin.createUser({ phone: b.data.phone, phone_confirm: true }); p = data?.user && { id: data.user.id }; }
    if (!p) return json(env, { error: 'Could not create user' }, 500);
    await sb.from('profiles').update({ role: b.data.role, full_name: b.data.fullName, branch_id: b.data.branchId ?? null, kyc_verified: true }).eq('id', p.id);
    await audit(sb, s, 'team.add', { user: p.id, role: b.data.role });
    return json(env, { ok: true }, 201);
  }

  async function markOverdue(env) {
    return db(env).from('loans').update({ status: 'overdue' }).eq('status', 'disbursed').lt('due_date', new Date().toISOString().slice(0, 10));
  }

  // ---------- Documents attached to an application ----------
  const MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  const KINDS = ['national_id', 'selfie', 'guarantor_id', 'proof_of_residence', 'proof_of_income', 'collateral', 'other'];
  const attachable = (s, l) => ['pending', 'inspecting', 'inspected'].includes(l.status) && visible(s, l) &&
    (s.role === 'secretary' ? l.created_by === s.id : s.role === 'loans_officer' ? l.inspector_id === s.id : true);
  const loanOf = async (sb, id) => (await sb.from('loans').select('*').eq('id', id).single()).data;

  async function docUploadUrl(req, env, id) {
    const [s, deny] = await guard(req, env, 'doc.upload'); if (deny) return deny;
    const b = await parse(req, z.object({ name: txt(1, 200), mime: z.enum(MIMES) })); if (!b.success) return bad(env, 'Only JPG, PNG, WebP or PDF files');
    const sb = db(env), loan = await loanOf(sb, id);
    if (!loan || !attachable(s, loan)) return json(env, { error: 'Files can no longer be added to this application' }, 403);
    const { count } = await sb.from('loan_documents').select('id', { count: 'exact', head: true }).eq('loan_id', id);
    if (count >= 15) return json(env, { error: 'Maximum 15 files per application' }, 409);
    const path = `${id}/${crypto.randomUUID()}-${b.data.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-60)}`;
    const { data, error } = await sb.storage.from('loan-docs').createSignedUploadUrl(path);
    if (error) return json(env, { error: 'Could not start upload' }, 500);
    return json(env, { path, token: data.token });
  }
  async function docRegister(req, env, id) {
    const [s, deny] = await guard(req, env, 'doc.upload'); if (deny) return deny;
    const b = await parse(req, z.object({ path: z.string(), kind: z.enum(KINDS), name: txt(1, 200), mime: z.enum(MIMES) })); if (!b.success) return bad(env);
    const sb = db(env), loan = await loanOf(sb, id);
    if (!loan || !attachable(s, loan) || !b.data.path.startsWith(id + '/')) return json(env, { error: 'Not allowed' }, 403);
    if ((await sb.storage.from('loan-docs').createSignedUrl(b.data.path, 10)).error) return bad(env, 'The upload was not found. Try again.');
    const { error } = await sb.from('loan_documents').insert({ loan_id: id, kind: b.data.kind, path: b.data.path, filename: b.data.name, mime: b.data.mime, uploaded_by: s.id });
    if (error) return json(env, { error: 'Could not save' }, 500);
    await audit(sb, s, 'doc.add', { loan: id, kind: b.data.kind });
    return json(env, { ok: true }, 201);
  }
  async function docList(req, env, id) {
    const [s, deny] = await guard(req, env, 'loan.view'); if (deny) return deny;
    const sb = db(env), loan = await loanOf(sb, id);
    if (!loan || !visible(s, loan) || !mayView(s, loan)) return json(env, { error: 'Loan not found' }, 404);
    const { data: docs } = await sb.from('loan_documents').select('*').eq('loan_id', id).order('created_at');
    const signed = docs?.length ? (await sb.storage.from('loan-docs').createSignedUrls(docs.map(d => d.path), 300)).data || [] : [];
    const url = Object.fromEntries(signed.map(u => [u.path, u.signedUrl]));
    return json(env, (docs || []).map(d => ({ ...d, url: url[d.path] })));
  }
  async function docRemove(req, env, id, docId) {
    const [s, deny] = await guard(req, env, 'doc.upload'); if (deny) return deny;
    const sb = db(env), loan = await loanOf(sb, id);
    const { data: d } = await sb.from('loan_documents').select('*').eq('id', docId).eq('loan_id', id).single();
    if (!d || !loan || !attachable(s, loan)) return json(env, { error: 'Not allowed' }, 403);
    if (d.uploaded_by !== s.id && !['manager', 'super_admin'].includes(s.role)) return forbidden(env);
    await sb.storage.from('loan-docs').remove([d.path]);
    await sb.from('loan_documents').delete().eq('id', docId);
    await audit(sb, s, 'doc.remove', { loan: id, kind: d.kind });
    return json(env, { ok: true });
  }

  // ---------- Team and branch management (super admin) ----------
  async function listTeam(req, env) {
    const [, deny] = await guard(req, env, 'team.manage', false); if (deny) return deny;
    return json(env, (await db(env).from('profiles').select('id,full_name,phone,role,branch_id,active').neq('role', 'customer').order('full_name')).data || []);
  }
  const updateSchema = z.object({ role: z.enum(['director', 'manager', 'loans_officer', 'cashier', 'secretary', 'super_admin']).optional(),
    branchId: uuid.nullable().optional(), active: z.boolean().optional() });
  async function updateTeam(req, env, id) {
    const [s, deny] = await guard(req, env, 'team.manage', false); if (deny) return deny;
    const b = await parse(req, updateSchema); if (!b.success) return bad(env);
    if (id === s.id) return bad(env, 'You cannot change your own account');
    const sb = db(env);
    const { data: t } = await sb.from('profiles').select('role,branch_id,active').eq('id', id).single();
    if (!t || t.role === 'customer') return json(env, { error: 'Staff member not found' }, 404);
    const next = { role: b.data.role ?? t.role, branch_id: b.data.branchId !== undefined ? b.data.branchId : t.branch_id, active: b.data.active ?? t.active };
    if (!ALL_BRANCHES.includes(next.role) && !next.branch_id) return bad(env, 'This role needs a branch');
    if (t.role === 'super_admin' && t.active && (next.role !== 'super_admin' || !next.active)) {
      const { count } = await sb.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'super_admin').eq('active', true);
      if (count <= 1) return json(env, { error: 'Keep at least one active super admin' }, 409);
    }
    await sb.from('profiles').update(next).eq('id', id);
    if (next.active !== t.active) await sb.auth.admin.updateUserById(id, { ban_duration: next.active ? 'none' : '876000h' });
    await audit(sb, s, 'team.update', { user: id, ...b.data });
    return json(env, { ok: true });
  }
  async function updateBranch(req, env, id) {
    const [s, deny] = await guard(req, env, 'team.manage', false); if (deny) return deny;
    const b = await parse(req, z.object({ name: txt(2, 80), county: z.string().max(80).optional() })); if (!b.success) return bad(env);
    await db(env).from('branches').update(b.data).eq('id', id);
    await audit(db(env), s, 'branch.update', { branch: id });
    return json(env, { ok: true });
  }

  const ID = '([0-9a-f-]{36})', L = '^/api/staff/loans/' + ID;
  const routes = [
    ['POST', /^\/api\/staff\/applications$/, capture],
    ['GET', /^\/api\/staff\/loans$/, listLoans],
    ['GET', new RegExp(L + '$'), getLoan],
    ['POST', new RegExp(L + '/assign$'), assign],
    ['POST', new RegExp(L + '/inspection$'), submitInspection],
    ['POST', new RegExp(L + '/decide$'), decide],
    ['POST', new RegExp(L + '/disburse$'), disburse],
    ['POST', new RegExp(L + '/repayments$'), recordRepayment],
    ['GET', /^\/api\/staff\/officers$/, listOfficers],
    ['GET', /^\/api\/staff\/report$/, report],
    ['GET', /^\/api\/staff\/branches$/, listBranches],
    ['POST', /^\/api\/staff\/branches$/, addBranch],
    ['POST', /^\/api\/staff\/team$/, addTeam],
    ['GET', /^\/api\/staff\/team$/, listTeam],
    ['POST', /^\/api\/staff\/team\/([0-9a-f-]{36})\/update$/, updateTeam],
    ['POST', /^\/api\/staff\/branches\/([0-9a-f-]{36})\/update$/, updateBranch],
    ['POST', new RegExp(L + '/documents/upload-url$'), docUploadUrl],
    ['GET', new RegExp(L + '/documents$'), docList],
    ['POST', new RegExp(L + '/documents$'), docRegister],
    ['POST', new RegExp(L + '/documents/' + ID + '/remove$'), docRemove],
  ];
  return { routes, markOverdue };
}
