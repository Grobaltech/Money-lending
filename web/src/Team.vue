<script setup>
import { ref, reactive, onMounted } from 'vue';
import { api } from './api';
const props = defineProps({ session: Object });
const roles = ['director', 'manager', 'loans_officer', 'cashier', 'secretary', 'super_admin'];
const branches = ref([]), team = ref([]), msg = ref('');
const nb = reactive({ name: '', county: '' });
const ns = reactive({ phone: '+256', fullName: '', role: 'secretary', branchId: '' });
const name = r => r.replace('_', ' ');
const load = async () => {
  const [b, t] = await Promise.all([api('/api/staff/branches', props.session), api('/api/staff/team', props.session)]);
  if (Array.isArray(b)) branches.value = b; if (Array.isArray(t)) team.value = t;
};
onMounted(load);
const done = r => { msg.value = r.error || 'Saved'; load(); return !r.error; };
async function addBranch() { if (done(await api('/api/staff/branches', props.session, { name: nb.name.trim(), county: nb.county.trim() || undefined }))) { nb.name = ''; nb.county = ''; } }
async function rename(b) { const n = prompt('Branch name', b.name); if (n && n.trim().length > 1) done(await api(`/api/staff/branches/${b.id}/update`, props.session, { name: n.trim(), county: b.county || undefined })); }
async function addStaff() {
  if (done(await api('/api/staff/team', props.session, { phone: ns.phone.trim(), fullName: ns.fullName.trim(), role: ns.role, branchId: ns.branchId || undefined })))
    Object.assign(ns, { phone: '+256', fullName: '', role: 'secretary', branchId: '' });
}
const update = async (m, patch) => done(await api(`/api/staff/team/${m.id}/update`, props.session, patch));
</script>

<template>
  <div class="mt-3 text-sm">
    <h3 class="font-semibold">Branches</h3>
    <div v-for="b in branches" :key="b.id" class="mt-1 flex items-center justify-between rounded-lg border p-2">
      <span>{{ b.name }}<span v-if="b.county" class="text-slate-500"> · {{ b.county }}</span></span>
      <button @click="rename(b)" class="underline">Rename</button></div>
    <div class="mt-2 flex gap-2"><input v-model="nb.name" placeholder="New branch name" aria-label="Branch name" class="w-full rounded-lg border p-2">
      <input v-model="nb.county" placeholder="District" aria-label="District" class="w-full rounded-lg border p-2">
      <button @click="addBranch" class="rounded-lg bg-indigo px-3 text-white">Add</button></div>

    <h3 class="mt-5 font-semibold">Staff</h3>
    <div v-for="m in team" :key="m.id" class="mt-2 rounded-lg border p-3" :class="!m.active && 'opacity-60'">
      <p class="font-medium">{{ m.full_name || m.phone }} <span v-if="!m.active" class="text-red-700">(switched off)</span></p>
      <p class="text-slate-500">{{ m.phone }}</p>
      <div v-if="m.id !== session.user.id" class="mt-2 grid grid-cols-2 gap-2">
        <select :value="m.role" @change="update(m, { role: $event.target.value })" :aria-label="'Role for ' + (m.full_name || m.phone)" class="rounded-lg border p-2">
          <option v-for="r in roles" :key="r" :value="r">{{ name(r) }}</option></select>
        <select :value="m.branch_id || ''" @change="update(m, { branchId: $event.target.value || null })" :aria-label="'Branch for ' + (m.full_name || m.phone)" class="rounded-lg border p-2">
          <option value="">All branches</option><option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option></select>
        <button @click="update(m, { active: !m.active })" class="col-span-2 rounded-lg border p-2">{{ m.active ? 'Switch off access' : 'Switch access back on' }}</button>
      </div>
      <p v-else class="mt-1 text-slate-500">This is you</p>
    </div>

    <h3 class="mt-5 font-semibold">Add staff member</h3>
    <input v-model="ns.fullName" placeholder="Full name" aria-label="Full name" class="mt-2 w-full rounded-lg border p-2">
    <input v-model="ns.phone" inputmode="tel" aria-label="Phone" class="mt-2 w-full rounded-lg border p-2">
    <select v-model="ns.role" aria-label="Role" class="mt-2 w-full rounded-lg border p-2"><option v-for="r in roles" :key="r" :value="r">{{ name(r) }}</option></select>
    <select v-model="ns.branchId" aria-label="Branch" class="mt-2 w-full rounded-lg border p-2"><option value="">No branch (director / super admin only)</option>
      <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option></select>
    <button @click="addStaff" class="mt-2 w-full rounded-lg bg-indigo p-2 font-semibold text-white">Add staff member</button>
    <p v-if="msg" role="status" class="mt-2">{{ msg }}</p>
  </div>
</template>
