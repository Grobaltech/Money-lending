<script setup>
import { reactive, ref } from 'vue';
import { api } from './api';
const props = defineProps({ session: Object, loan: Object });
const emit = defineEmits(['done', 'cancel']);
const f = reactive({ contactedAt: '', visitedAt: '', visitLocation: '', idVerified: false, residenceVerified: false, incomeVerified: false,
  guarantorContacted: false, estimatedIncome: 0, findings: '', recommendation: 'approve', recommendedAmount: '' });
const msg = ref('');
const checks = [['idVerified', 'I saw the original National ID and it matches'], ['residenceVerified', 'Residence / business location confirmed'],
  ['incomeVerified', 'Income confirmed'], ['guarantorContacted', 'Guarantor contacted']];

async function submit() {
  const iso = v => v ? new Date(v).toISOString() : '';
  const r = await api(`/api/staff/loans/${props.loan.id}/inspection`, props.session, {
    contactedAt: iso(f.contactedAt), visitedAt: iso(f.visitedAt), visitLocation: f.visitLocation.trim(),
    idVerified: f.idVerified, residenceVerified: f.residenceVerified, incomeVerified: f.incomeVerified, guarantorContacted: f.guarantorContacted,
    estimatedIncome: Number(f.estimatedIncome) || 0, findings: f.findings.trim(), recommendation: f.recommendation,
    recommendedAmount: f.recommendedAmount ? Number(f.recommendedAmount) : undefined });
  if (r.error) msg.value = r.error; else emit('done');
}
</script>

<template>
  <form @submit.prevent="submit" class="mt-3 rounded-lg bg-mist p-3 text-sm">
    <p class="font-semibold">Inspection report · {{ loan.profiles?.full_name }}</p>
    <label class="mt-2 block" for="ca">Date and time you contacted the applicant</label>
    <input id="ca" v-model="f.contactedAt" type="datetime-local" class="w-full rounded-lg border p-2">
    <label class="mt-2 block" for="va">Date and time of the visit</label>
    <input id="va" v-model="f.visitedAt" type="datetime-local" class="w-full rounded-lg border p-2">
    <label class="mt-2 block" for="vl">Where you inspected</label>
    <input id="vl" v-model="f.visitLocation" class="w-full rounded-lg border p-2">
    <label v-for="[k, l] in checks" :key="k" class="mt-2 flex items-center gap-2"><input type="checkbox" v-model="f[k]"> {{ l }}</label>
    <label class="mt-2 block" for="ei">Income you estimate per month (UGX)</label>
    <input id="ei" v-model="f.estimatedIncome" type="number" class="w-full rounded-lg border p-2">
    <label class="mt-2 block" for="fi">Findings</label>
    <textarea id="fi" v-model="f.findings" rows="4" class="w-full rounded-lg border p-2"></textarea>
    <label class="mt-2 block" for="rc">Recommendation</label>
    <select id="rc" v-model="f.recommendation" class="w-full rounded-lg border p-2"><option value="approve">Approve</option><option value="reject">Reject</option></select>
    <label class="mt-2 block" for="ra">Recommended amount, if lower than requested (optional)</label>
    <input id="ra" v-model="f.recommendedAmount" type="number" class="w-full rounded-lg border p-2">
    <div class="mt-3 flex gap-2"><button class="rounded-lg bg-indigo px-4 py-2 text-white">Submit report</button>
      <button type="button" @click="emit('cancel')" class="rounded-lg border px-4 py-2">Cancel</button></div>
    <p v-if="msg" role="status" class="mt-2 text-red-700">{{ msg }}</p>
  </form>
</template>
