<script setup>
import { ref, onMounted } from 'vue';
import { supabase } from './supabase';
import { api } from './api';
const props = defineProps({ session: Object, loanId: String, editable: Boolean, isManager: Boolean, me: String });
const kinds = [['national_id', 'National ID'], ['selfie', 'Selfie with ID'], ['guarantor_id', 'Guarantor ID'], ['proof_of_residence', 'Proof of residence'],
  ['proof_of_income', 'Proof of income'], ['collateral', 'Collateral photo'], ['other', 'Other']];
const label = Object.fromEntries(kinds);
const docs = ref([]), kind = ref('national_id'), msg = ref(''), busy = ref(false);
const base = `/api/staff/loans/${props.loanId}/documents`;
const load = async () => { const r = await api(base, props.session); if (Array.isArray(r)) docs.value = r; else msg.value = r.error; };
onMounted(load);

async function upload(e) {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { msg.value = 'File is larger than 5 MB'; return; }
  busy.value = true; msg.value = '';
  try {
    const u = await api(base + '/upload-url', props.session, { name: file.name, mime: file.type });
    if (u.error) throw new Error(u.error);
    const { error } = await supabase.storage.from('loan-docs').uploadToSignedUrl(u.path, u.token, file, { contentType: file.type });
    if (error) throw error;
    const r = await api(base, props.session, { path: u.path, kind: kind.value, name: file.name, mime: file.type });
    if (r.error) throw new Error(r.error);
    await load();
  } catch (err) { msg.value = err.message; } finally { busy.value = false; }
}
async function remove(d) {
  if (!confirm('Remove this file?')) return;
  const r = await api(`${base}/${d.id}/remove`, props.session, {});
  msg.value = r.error || ''; load();
}
</script>

<template>
  <div class="mt-3 border-t pt-2 text-sm">
    <p class="font-semibold">Documents ({{ docs.length }})</p>
    <p v-if="!docs.length" class="text-slate-600">No files attached.</p>
    <ul class="mt-2 grid grid-cols-2 gap-2">
      <li v-for="d in docs" :key="d.id" class="rounded-lg border bg-white p-2">
        <a :href="d.url" target="_blank" rel="noopener">
          <img v-if="d.mime.startsWith('image/')" :src="d.url" :alt="label[d.kind]" class="h-24 w-full rounded object-cover">
          <span v-else class="flex h-24 items-center justify-center rounded bg-mist">PDF</span></a>
        <p class="mt-1 font-medium">{{ label[d.kind] }}</p>
        <button v-if="editable && (isManager || d.uploaded_by === me)" @click="remove(d)" class="text-red-700 underline">Remove</button>
      </li>
    </ul>
    <div v-if="editable" class="mt-3">
      <label for="dk" class="block">Type of document</label>
      <select id="dk" v-model="kind" class="mt-1 w-full rounded-lg border p-2"><option v-for="[k, n] in kinds" :key="k" :value="k">{{ n }}</option></select>
      <label for="df" class="mt-2 block">Take a photo or choose a file (JPG, PNG, PDF, max 5 MB)</label>
      <input id="df" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" :disabled="busy" @change="upload" class="mt-1 w-full">
      <p v-if="busy" class="mt-1">Uploading…</p>
    </div>
    <p v-if="msg" role="status" class="mt-2 text-red-700">{{ msg }}</p>
  </div>
</template>
