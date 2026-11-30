<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { api } from './api';
import ApplicationForm from './ApplicationForm.vue';
import InspectionForm from './InspectionForm.vue';
import Documents from './Documents.vue';
import Team from './Team.vue';
const props = defineProps({ session: Object, role: String });
const is = (...r) => r.includes(props.role);
const can = { capture: is('secretary', 'cashier', 'super_admin'), assign: is('manager', 'super_admin'), inspect: is('loans_officer', 'super_admin'),
  decide: is('manager', 'super_admin'), pay: is('cashier', 'manager', 'super_admin'), report: is('manager', 'director', 'super_admin') };
const ugx = n => 'UGX ' + Number(n || 0).toLocaleString('en-UG');
const label = { pending: 'Waiting for a loans officer', inspecting: 'Being inspected', inspected: 'Waiting for approval',
  approved: 'Approved, waiting for payout', disbursed: 'Paid out', overdue: 'Overdue', repaid: 'Repaid', rejected: 'Rejected' };

const tab = ref('apps'), msg = ref(''), status = ref(''), loans = ref([]), officers = ref([]), report = ref(null), sel = ref(null), act = ref(null);
const f = reactive({ amount: 0, method: 'cash', reference: '', note: '', receipt: '', officerId: '' });

async function load() {
  const r = await api('/api/staff/loans' + (status.value ? `?status=${status.value}` : ''), props.session);
  if (Array.isArray(r)) loans.value = r; else msg.value = r.error;
}
onMounted(async () => {
  load();
  if (can.assign) { const o = await api('/api/staff/officers', props.session); if (Array.isArray(o)) officers.value = o; }
});
const loadReport = async () => { const r = await api('/api/staff/report', props.session); if (r.error) msg.value = r.error; else report.value = r; };
const view = async l => { const r = await api('/api/staff/loans/' + l.id, props.session); if (r.error) msg.value = r.error; else sel.value = r; return r; };

function open(type, loan) {
  act.value = { type, loan };
  Object.assign(f, { amount: type === 'approve' ? (sel.value?.inspection?.recommended_amount ?? loan.principal) : loan.total_due - loan.paid,
    method: 'cash', reference: '', note: '', receipt: crypto.randomUUID(), officerId: '' });
}
async function review(l) { await view(l); open('approve', l); }
async function claim(l) { const r = await api(`/api/staff/loans/${l.id}/assign`, props.session, {}); msg.value = r.error || 'Taken. Contact the applicant.'; load(); }
async function submit() {
  const { type, loan } = act.value, base = `/api/staff/loans/${loan.id}`, s = props.session;
  const r = type === 'assign' ? await api(base + '/assign', s, { officerId: f.officerId })
    : type === 'approve' || type === 'reject' ? await api(base + '/decide', s, { decision: type, reason: f.note || undefined, amount: type === 'approve' ? Number(f.amount) : undefined })
    : type === 'disburse' ? await api(base + '/disburse', s, { method: f.method, reference: f.reference || undefined })
    : await api(base + '/repayments', s, { amount: Number(f.amount), method: f.method, reference: f.reference || undefined, note: f.note || undefined, receipt: f.receipt });
  msg.value = r.error || 'Saved';
  if (!r.error) { act.value = null; sel.value = null; load(); }
}
const tabs = computed(() => [['apps', 'Applications'], ...(can.capture ? [['new', 'New application']] : []), ...(can.report ? [['report', 'Report']] : []), ...(is('super_admin') ? [['team', 'Team']] : [])]);
const canAttach = l => ['pending', 'inspecting', 'inspected'].includes(l.status) && is('secretary', 'cashier', 'loans_officer', 'manager', 'super_admin');
const print = () => window.print();
</script>

<template>
  <section class="mt-6 rounded-2xl bg-white p-4 shadow-sm">
    <h2 class="font-semibold">Branch desk <span class="text-sm font-normal text-slate-500">({{ role.replace('_', ' ') }})</span></h2>
    <div class="mt-2 flex flex-wrap gap-2 text-sm" role="tablist">
      <button v-for="[k, n] in tabs" :key="k" role="tab" :aria-selected="tab === k" @click="tab = k; k === 'report' && loadReport()"
        class="rounded-lg px-3 py-2" :class="tab === k ? 'bg-indigo text-white' : 'border'">{{ n }}</button>
    </div>

    <div v-if="tab === 'apps'" class="mt-3">
      <select v-model="status" @change="load" aria-label="Filter by status" class="w-full rounded-lg border p-2 text-sm">
        <option value="">All open</option><option v-for="(n, k) in label" :key="k" :value="k">{{ n }}</option></select>
      <p v-if="!loans.length" class="mt-3 text-sm text-slate-600">Nothing here yet.</p>
      <div v-for="l in loans" :key="l.id" class="mt-2 rounded-lg border p-3 text-sm">
        <p class="font-medium">{{ l.profiles?.full_name || l.profiles?.phone }} · {{ ugx(l.principal) }}</p>
        <p class="text-slate-600">{{ label[l.status] }}<template v-if="l.paid || ['disbursed','overdue'].includes(l.status)"> · balance {{ ugx(l.total_due - l.paid) }} · due {{ l.due_date }}</template></p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button @click="view(l)" class="rounded-lg border px-3 py-2">View</button>
          <button v-if="l.status === 'pending' && is('loans_officer')" @click="claim(l)" class="rounded-lg bg-indigo px-3 py-2 text-white">Take this</button>
          <button v-if="['pending','inspecting'].includes(l.status) && can.assign" @click="open('assign', l)" class="rounded-lg bg-indigo px-3 py-2 text-white">{{ l.status === 'pending' ? 'Assign officer' : 'Reassign' }}</button>
          <button v-if="l.status === 'inspecting' && can.inspect" @click="open('inspect', l)" class="rounded-lg bg-indigo px-3 py-2 text-white">File report</button>
          <button v-if="l.status === 'inspected' && can.decide" @click="review(l)" class="rounded-lg bg-indigo px-3 py-2 text-white">Review &amp; decide</button>
          <button v-if="['pending','inspecting'].includes(l.status) && can.decide" @click="open('reject', l)" class="rounded-lg border px-3 py-2">Reject</button>
          <button v-if="l.status === 'approved' && can.pay" @click="open('disburse', l)" class="rounded-lg bg-mango px-3 py-2 font-semibold">Record payout</button>
          <button v-if="['disbursed','overdue'].includes(l.status) && can.pay" @click="open('repay', l)" class="rounded-lg bg-indigo px-3 py-2 text-white">Record repayment</button>
        </div>
      </div>

      <div v-if="sel" class="mt-3 rounded-lg bg-mist p-3 text-sm">
        <div id="print-area">
        <p class="hidden font-bold print:block">Loan application</p>
        <p class="font-semibold">{{ sel.form?.applicant?.fullName || sel.loan.profiles?.full_name }} · {{ sel.loan.profiles?.phone }}</p>
        <template v-if="sel.form">
          <p>NIN {{ sel.form.applicant.nin }} · born {{ sel.form.applicant.dob }} · {{ sel.form.applicant.address }}</p>
          <p>{{ sel.form.applicant.occupation }} · income {{ ugx(sel.form.applicant.monthlyIncome) }}</p>
          <p>Purpose: {{ sel.form.purpose }} · repay from: {{ sel.form.repaymentSource }}</p>
          <p>Next of kin: {{ sel.form.nextOfKin.name }} ({{ sel.form.nextOfKin.relation }}) {{ sel.form.nextOfKin.phone }}</p>
          <p v-if="sel.form.guarantor">Guarantor: {{ sel.form.guarantor.name }} {{ sel.form.guarantor.phone }}</p>
          <p v-if="sel.form.collateral">Collateral: {{ sel.form.collateral }}</p>
        </template>
        <div v-if="sel.inspection" class="mt-2 border-t pt-2">
          <p class="font-semibold">Inspection: recommends {{ sel.inspection.recommendation }}<template v-if="sel.inspection.recommended_amount"> ({{ ugx(sel.inspection.recommended_amount) }})</template></p>
          <p>ID {{ sel.inspection.id_verified ? 'verified' : 'NOT verified' }} · residence {{ sel.inspection.residence_verified ? 'ok' : 'not confirmed' }} · income {{ sel.inspection.income_verified ? 'ok' : 'not confirmed' }} · guarantor {{ sel.inspection.guarantor_contacted ? 'contacted' : 'not contacted' }}</p>
          <p>Visited {{ new Date(sel.inspection.visited_at).toLocaleString('en-UG') }} at {{ sel.inspection.visit_location }} · est. income {{ ugx(sel.inspection.estimated_income) }}</p>
          <p class="whitespace-pre-line">{{ sel.inspection.findings }}</p>
        </div>
        <p class="mt-1 hidden print:block">Requested {{ ugx(sel.loan.principal) }} · repay {{ ugx(sel.loan.total_due) }} · status {{ label[sel.loan.status] }}</p>
        <div class="mt-8 hidden grid-cols-3 gap-6 text-xs print:grid"><p class="border-t pt-1">Applicant</p><p class="border-t pt-1">Loans officer</p><p class="border-t pt-1">Manager</p></div>
        </div>
        <div class="print:hidden">
          <Documents :key="sel.loan.id" :session="session" :loan-id="sel.loan.id" :editable="canAttach(sel.loan)" :is-manager="is('manager', 'super_admin')" :me="session.user.id" />
          <button @click="print" class="mt-3 rounded-lg border px-3 py-1">Print</button>
          <button @click="sel = null" class="ml-2 mt-2 rounded-lg border px-3 py-1">Close</button>
        </div>
      </div>

      <InspectionForm v-if="act?.type === 'inspect'" :session="session" :loan="act.loan" @cancel="act = null" @done="act = null; msg = 'Report submitted'; load()" />
      <form v-else-if="act" @submit.prevent="submit" class="mt-3 rounded-lg bg-mist p-3 text-sm">
        <p class="font-semibold capitalize">{{ act.type }} · {{ act.loan.profiles?.full_name }}</p>
        <template v-if="act.type === 'assign'">
          <label class="mt-2 block" for="of">Loans officer</label>
          <select id="of" v-model="f.officerId" class="w-full rounded-lg border p-2"><option value="" disabled>Choose…</option>
            <option v-for="o in officers" :key="o.id" :value="o.id">{{ o.full_name }}</option></select></template>
        <template v-if="['approve','repay'].includes(act.type)">
          <label class="mt-2 block" for="am">{{ act.type === 'approve' ? 'Amount to approve (UGX, can be lower)' : 'Amount received (UGX)' }}</label>
          <input id="am" v-model="f.amount" type="number" min="1" class="w-full rounded-lg border p-2"></template>
        <template v-if="['repay','disburse'].includes(act.type)">
          <label class="mt-2 block" for="me">Method</label>
          <select id="me" v-model="f.method" class="w-full rounded-lg border p-2"><option>cash</option><option>mobile_money</option><option>bank</option><option>other</option></select>
          <label class="mt-2 block" for="rf">Transaction reference {{ f.method === 'cash' ? '(optional)' : '' }}</label>
          <input id="rf" v-model="f.reference" class="w-full rounded-lg border p-2"></template>
        <template v-if="act.type !== 'assign'">
          <label class="mt-2 block" for="nt">{{ act.type === 'reject' ? 'Reason (required)' : act.type === 'approve' ? 'Note (required if the inspector recommended rejection)' : 'Note (optional)' }}</label>
          <input id="nt" v-model="f.note" class="w-full rounded-lg border p-2"></template>
        <div class="mt-3 flex gap-2"><button class="rounded-lg bg-indigo px-4 py-2 text-white">Confirm</button>
          <button type="button" @click="act = null" class="rounded-lg border px-4 py-2">Cancel</button></div>
      </form>
    </div>

    <Team v-if="tab === 'team'" :session="session" />
    <ApplicationForm v-if="tab === 'new'" :session="session" @done="tab = 'apps'; load()" />

    <dl v-if="tab === 'report' && report" class="mt-3 space-y-1 text-sm">
      <div class="flex justify-between"><dt>Loans issued</dt><dd>{{ report.loans }}</dd></div>
      <div class="flex justify-between"><dt>Disbursed</dt><dd>{{ ugx(report.disbursed) }}</dd></div>
      <div class="flex justify-between"><dt>Expected fees</dt><dd>{{ ugx(report.expectedFees) }}</dd></div>
      <div class="flex justify-between"><dt>Collected</dt><dd>{{ ugx(report.collected) }}</dd></div>
      <div class="flex justify-between"><dt>Outstanding</dt><dd>{{ ugx(report.outstanding) }}</dd></div>
      <div class="flex justify-between"><dt>Overdue loans</dt><dd>{{ report.overdueLoans }} ({{ ugx(report.overdueOutstanding) }})</dd></div>
      <div class="flex justify-between font-semibold"><dt>Portfolio at risk</dt><dd>{{ report.portfolioAtRisk }}%</dd></div>
    </dl>
    <p v-if="msg" role="status" class="mt-3 text-sm">{{ msg }}</p>
  </section>
</template>
