<script setup>
import { ref, onMounted } from 'vue';
import { api } from './api';
const props = defineProps({ session: Object, manual: Boolean });
const q = ref({ kyc: [], loans: [] }), msg = ref('');
const load = async () => { const r = await api('/api/admin/queue', props.session); if (r.error) msg.value = r.error; else q.value = r; };
onMounted(load);
async function act(kind, id, decision) {
  const r = await api(`/api/admin/${kind}/${id}/${kind === 'kyc' ? 'review' : 'decide'}`, props.session, { decision });
  msg.value = r.error || 'Done'; load();
}
const ugx = n => 'UGX ' + Number(n).toLocaleString('en-UG');
</script>

<template>
  <section class="mt-6 rounded-2xl bg-white p-5 shadow-sm">
    <h2 class="font-semibold">Staff queue</h2>
    <h3 class="mt-3 text-sm font-medium">ID checks ({{ q.kyc.length }})</h3>
    <div v-for="k in q.kyc" :key="k.id" class="mt-2 rounded-lg border p-3 text-sm">
      <p class="font-medium">{{ k.full_name }} · {{ k.nin }}</p>
      <div class="mt-2 flex gap-2"><a :href="k.id_url" target="_blank" rel="noopener"><img :src="k.id_url" alt="ID" class="h-24 rounded"></a>
        <a :href="k.selfie_url" target="_blank" rel="noopener"><img :src="k.selfie_url" alt="Selfie" class="h-24 rounded"></a></div>
      <div class="mt-2 flex gap-2">
        <button @click="act('kyc', k.id, 'approve')" class="rounded-lg bg-indigo px-3 py-2 text-white">Approve</button>
        <button @click="act('kyc', k.id, 'reject')" class="rounded-lg border px-3 py-2">Reject</button></div>
    </div>
    <template v-if="!manual"><h3 class="mt-4 text-sm font-medium">Loan applications ({{ q.loans.length }})</h3>
    <div v-for="l in q.loans" :key="l.id" class="mt-2 rounded-lg border p-3 text-sm">
      <p>{{ ugx(l.principal) }} · repay {{ ugx(l.total_due) }} by {{ l.due_date }}</p>
      <div class="mt-2 flex gap-2">
        <button @click="act('loans', l.id, 'approve')" class="rounded-lg bg-mango px-3 py-2 font-semibold">Approve &amp; pay out</button>
        <button @click="act('loans', l.id, 'reject')" class="rounded-lg border px-3 py-2">Reject</button></div>
    </div>
    </template>
    <p v-if="msg" role="status" class="mt-3 text-sm">{{ msg }}</p>
  </section>
</template>
