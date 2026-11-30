<script setup>
import { ref, reactive, onMounted } from 'vue';
import { supabase } from './supabase';
import { api } from './api';
const props = defineProps({ session: Object });
const emit = defineEmits(['done']);
const groups = [
  ['Applicant', [['fullName', 'Full name (as on National ID)'], ['phone', 'Phone (+256…)', 'tel'], ['nin', 'NIN'], ['dob', 'Date of birth', 'date'],
    ['address', 'Home address'], ['occupation', 'Occupation'], ['employer', 'Employer / business (optional)'], ['monthlyIncome', 'Monthly income (UGX)', 'number']]],
  ['Next of kin', [['kinName', 'Full name'], ['kinPhone', 'Phone (+256…)', 'tel'], ['kinRelation', 'Relationship']]],
  ['Guarantor (optional)', [['gName', 'Full name'], ['gPhone', 'Phone (+256…)', 'tel'], ['gNin', 'NIN']]],
  ['Loan', [['amount', 'Amount requested (UGX)', 'number'], ['purpose', 'Purpose of the loan'], ['repaymentSource', 'How will it be repaid?'], ['collateral', 'Collateral (optional)']]],
];
const f = reactive({ phone: '+256', kinPhone: '+256', gPhone: '+256', gender: 'female', monthlyIncome: 0, amount: 100000 });
const product = ref(null), msg = ref(''), busy = ref(false);
onMounted(async () => { product.value = (await supabase.from('loan_products').select('*').eq('active', true).limit(1).maybeSingle()).data; });
const t = k => (f[k] || '').toString().trim();

async function submit() {
  busy.value = true; msg.value = '';
  const body = {
    applicant: { fullName: t('fullName'), phone: t('phone'), nin: t('nin').toUpperCase(), dob: f.dob, gender: f.gender, address: t('address'),
      occupation: t('occupation'), employer: t('employer') || undefined, monthlyIncome: Number(f.monthlyIncome) || 0 },
    nextOfKin: { name: t('kinName'), phone: t('kinPhone'), relation: t('kinRelation') },
    guarantor: t('gName') ? { name: t('gName'), phone: t('gPhone'), nin: t('gNin').toUpperCase() } : undefined,
    loan: { productId: product.value?.id, amount: Number(f.amount), purpose: t('purpose'), repaymentSource: t('repaymentSource') },
    collateral: t('collateral') || undefined,
  };
  const r = await api('/api/staff/applications', props.session, body);
  busy.value = false;
  msg.value = r.error || 'Application saved. It now waits for a loans officer.';
  if (!r.error) emit('done');
}
</script>

<template>
  <form @submit.prevent="submit" class="mt-3 text-sm">
    <fieldset v-for="[title, fields] in groups" :key="title" class="mt-4">
      <legend class="font-semibold">{{ title }}</legend>
      <template v-for="[k, label, type] in fields" :key="k">
        <label :for="'f-' + k" class="mt-2 block">{{ label }}</label>
        <input :id="'f-' + k" v-model="f[k]" :type="type || 'text'" :inputmode="type === 'number' ? 'numeric' : undefined"
          class="mt-1 w-full rounded-lg border p-2" :class="k === 'nin' || k === 'gNin' ? 'uppercase' : ''">
        <select v-if="k === 'dob'" v-model="f.gender" aria-label="Gender" class="mt-2 w-full rounded-lg border p-2">
          <option value="female">Female</option><option value="male">Male</option><option value="other">Other</option></select>
      </template>
    </fieldset>
    <p v-if="product" class="mt-3 text-slate-600">Limits: UGX {{ product.min_amount.toLocaleString() }} to {{ product.max_amount.toLocaleString() }} · fee {{ product.fee_pct }}% · {{ product.term_days }} days</p>
    <button :disabled="busy" class="mt-3 w-full rounded-lg bg-mango p-3 font-semibold disabled:opacity-50">{{ busy ? 'Saving…' : 'Save application' }}</button>
    <p v-if="msg" role="status" class="mt-2">{{ msg }}</p>
  </form>
</template>
