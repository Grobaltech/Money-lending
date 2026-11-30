// MTN MoMo Open API (Collections = repayments, Disbursements = loan payouts).
const base = env => env.MTN_ENV === 'sandbox' ? 'https://sandbox.momodeveloper.mtn.com' : 'https://proxy.momoapi.mtn.com';
const creds = (env, p) => p === 'collection'
  ? { user: env.MTN_COL_USER, key: env.MTN_COL_KEY, sub: env.MTN_COL_SUB }
  : { user: env.MTN_DIS_USER, key: env.MTN_DIS_KEY, sub: env.MTN_DIS_SUB };

async function headers(env, p, extra = {}) {
  const c = creds(env, p);
  const r = await fetch(`${base(env)}/${p}/token/`, { method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(`${c.user}:${c.key}`), 'Ocp-Apim-Subscription-Key': c.sub } });
  if (!r.ok) throw new Error('MTN token ' + r.status);
  const { access_token } = await r.json();
  return { Authorization: `Bearer ${access_token}`, 'Ocp-Apim-Subscription-Key': c.sub,
    'X-Target-Environment': env.MTN_ENV === 'sandbox' ? 'sandbox' : 'mtnuganda', 'Content-Type': 'application/json', ...extra };
}
const party = phone => ({ partyIdType: 'MSISDN', partyId: phone.replace(/^\+/, '') });
const money = (env, amount) => ({ amount: String(amount), currency: env.MTN_CURRENCY || 'UGX' });

export async function requestToPay(env, { ref, amount, phone, externalId, callback }) {
  const h = await headers(env, 'collection', { 'X-Reference-Id': ref, 'X-Callback-Url': callback });
  const r = await fetch(`${base(env)}/collection/v1_0/requesttopay`, { method: 'POST', headers: h,
    body: JSON.stringify({ ...money(env, amount), externalId, payer: party(phone), payerMessage: 'Loan repayment', payeeNote: 'Repayment' }) });
  if (r.status !== 202) throw new Error('MTN requesttopay ' + r.status);
}

export async function transfer(env, { ref, amount, phone, externalId, callback }) {
  const h = await headers(env, 'disbursement', { 'X-Reference-Id': ref, 'X-Callback-Url': callback });
  const r = await fetch(`${base(env)}/disbursement/v1_0/transfer`, { method: 'POST', headers: h,
    body: JSON.stringify({ ...money(env, amount), externalId, payee: party(phone), payerMessage: 'Loan', payeeNote: 'Loan disbursement' }) });
  if (r.status !== 202) throw new Error('MTN transfer ' + r.status);
}

// Callbacks are not trusted: we always pull the real status from MTN.
export async function getStatus(env, direction, ref) {
  const p = direction === 'collect' ? 'collection' : 'disbursement';
  const path = direction === 'collect' ? 'requesttopay' : 'transfer';
  const r = await fetch(`${base(env)}/${p}/v1_0/${path}/${ref}`, { headers: await headers(env, p) });
  if (!r.ok) throw new Error('MTN status ' + r.status);
  return r.json(); // { status: 'PENDING'|'SUCCESSFUL'|'FAILED', financialTransactionId, ... }
}
