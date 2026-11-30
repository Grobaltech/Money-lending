<script setup>
import { ref, computed, onMounted } from 'vue';
import { supabase } from './supabase';
import { api } from './api';
import Kyc from './Kyc.vue';
import Admin from './Admin.vue';
import Desk from './Desk.vue';
const manual = import.meta.env.VITE_MANUAL_MODE === 'true';
import Notifications from './Notifications.vue';

const product = ref({ id: null, min_amount: 20000, max_amount: 1000000, fee_pct: 2.8, term_days: 30 });
const amount = ref(100000);
const session = ref(null);
const phone = ref(''), code = ref(''), otpSent = ref(false);
const loans = ref([]), msg = ref(''), profile = ref(null);

const fee = computed(() => Math.round(amount.value * product.value.fee_pct / 100));
const total = computed(() => amount.value + fee.value);
const dueDate = computed(() => new Date(Date.now() + product.value.term_days * 864e5)
  .toLocaleDateString('en-UG', { day: 'numeric', month: 'long', year: 'numeric' }));
const ugx = n => 'UGX ' + n.toLocaleString('en-UG');

async function loadLoans() {
  const { data: pr } = await supabase.from('profiles').select('role,kyc_verified').eq('id', session.value.user.id).single();
  profile.value = pr;
  const { data } = await supabase.from('loans').select('*').eq('user_id', session.value.user.id).order('created_at', { ascending: false });
  loans.value = data || [];
}
onMounted(async () => {
  const { data: p } = await supabase.from('loan_products').select('*').limit(1).maybeSingle();
  if (p) { product.value = p; amount.value = Math.min(100000, p.max_amount); }
  const { data } = await supabase.auth.getSession();
  session.value = data.session;
  supabase.auth.onAuthStateChange((_, s) => { session.value = s; if (s) loadLoans(); });
  if (data.session) loadLoans();
});

async function sendCode() {
  const { error } = await supabase.auth.signInWithOtp({ phone: phone.value });
  if (error) msg.value = error.message; else otpSent.value = true;
}
async function verify() {
  const { error } = await supabase.auth.verifyOtp({ phone: phone.value, token: code.value, type: 'sms' });
  if (error) msg.value = error.message;
}
async function apply() {
  msg.value = '';
  const r = await fetch((import.meta.env.VITE_API_URL || '') + '/api/loans/apply', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.value.access_token },
    body: JSON.stringify({ productId: product.value.id, amount: amount.value }) });
  const j = await r.json();
  msg.value = r.ok ? 'Application received.' : j.error;
  if (r.ok) loadLoans();
}
async function repay(l) {
  const r = await api('/api/momo/collect', session.value, { loanId: l.id });
  msg.value = r.message || r.error;
}
</script>

<template>
  <main class="mx-auto max-w-md px-5 py-8">
    <h1 class="text-3xl font-extrabold text-indigo">Kopa</h1>
    <p class="mt-1 text-slate-600">Borrow on your phone. See the full cost first.</p>

    <section class="mt-6 rounded-2xl bg-white p-5 shadow-sm" aria-labelledby="calc">
      <h2 id="calc" class="font-semibold">How much do you need?</h2>
      <p class="mt-2 text-4xl font-bold">{{ ugx(amount) }}</p>
      <input type="range" v-model.number="amount" :min="product.min_amount" :max="product.max_amount" step="10000"
             class="mt-3 w-full accent-indigo" aria-label="Loan amount">
      <dl class="mt-4 space-y-1 text-sm">
        <div class="flex justify-between"><dt>Fee ({{ product.fee_pct }}%)</dt><dd>{{ ugx(fee) }}</dd></div>
        <div class="flex justify-between font-semibold"><dt>You repay</dt><dd>{{ ugx(total) }}</dd></div>
        <div class="flex justify-between"><dt>Due on</dt><dd>{{ dueDate }}</dd></div>
      </dl>
    </section>

    <section v-if="!session" class="mt-6 rounded-2xl bg-white p-5 shadow-sm">
      <label class="block text-sm font-medium" for="ph">Phone number</label>
      <input id="ph" v-model="phone" inputmode="tel" placeholder="+2567…" class="mt-1 w-full rounded-lg border p-3">
      <template v-if="otpSent">
        <label class="mt-3 block text-sm font-medium" for="cd">Code from SMS</label>
        <input id="cd" v-model="code" inputmode="numeric" class="mt-1 w-full rounded-lg border p-3">
        <button @click="verify" class="mt-4 w-full rounded-xl bg-indigo p-3 font-semibold text-white">Sign in</button>
      </template>
      <button v-else @click="sendCode" class="mt-4 w-full rounded-xl bg-indigo p-3 font-semibold text-white">Send code</button>
    </section>

    <template v-else>
      <Notifications :session="session" />
      <Desk v-if="profile && profile.role !== 'customer'" :session="session" :role="profile.role" />
      <Admin v-if="profile && ['manager','super_admin'].includes(profile.role)" :session="session" :manual="manual" />
      <Kyc v-if="profile && !profile.kyc_verified" :session="session" @done="loadLoans" />
      <p v-else-if="manual" class="mt-6 rounded-xl bg-white p-4 text-sm shadow-sm">To apply, visit your nearest branch with your National ID.</p>
      <button v-else @click="apply" class="mt-6 w-full rounded-xl bg-mango p-4 font-bold text-ink transition-transform active:scale-95">
        Apply for {{ ugx(amount) }}
      </button>
      <ul class="mt-6 space-y-2">
        <li v-for="l in loans" :key="l.id" class="flex justify-between rounded-xl bg-white p-4 text-sm shadow-sm">
          <span>{{ ugx(l.principal) }} · due {{ l.due_date }}</span><span class="font-semibold">{{ l.status }}</span>
          <button v-if="!manual && ['disbursed','overdue'].includes(l.status)" @click="repay(l)" class="ml-2 rounded-lg bg-indigo px-3 py-1 text-white">Repay</button>
        </li>
      </ul>
    </template>
    <p v-if="msg" role="status" class="mt-4 text-sm text-red-700">{{ msg }}</p>
  </main>
</template>
