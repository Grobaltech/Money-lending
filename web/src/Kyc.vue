<script setup>
import { ref } from 'vue';
import { supabase } from './supabase';
import { api } from './api';
const props = defineProps({ session: Object });
const emit = defineEmits(['done']);
const nin = ref(''), name = ref(''), idFile = ref(null), selfie = ref(null), msg = ref(''), busy = ref(false);

async function submit() {
  if (!idFile.value || !selfie.value) { msg.value = 'Add both photos.'; return; }
  busy.value = true; msg.value = '';
  const uid = props.session.user.id;
  const up = async (file, label) => {
    const path = `${uid}/${label}-${Date.now()}`;
    const { error } = await supabase.storage.from('kyc').upload(path, file, { contentType: file.type });
    if (error) throw error;
    return path;
  };
  try {
    const idPath = await up(idFile.value, 'id'), selfiePath = await up(selfie.value, 'selfie');
    const r = await api('/api/kyc/submit', props.session,
      { nin: nin.value.trim().toUpperCase(), fullName: name.value.trim(), idPath, selfiePath });
    msg.value = r.error || 'Submitted. We will review it shortly.';
    if (!r.error) emit('done');
  } catch (e) { msg.value = e.message; } finally { busy.value = false; }
}
</script>

<template>
  <section class="mt-6 rounded-2xl bg-white p-5 shadow-sm">
    <h2 class="font-semibold">Verify your identity</h2>
    <p class="text-sm text-slate-600">Required once before your first loan.</p>
    <label class="mt-3 block text-sm font-medium" for="fn">Full name (as on your National ID)</label>
    <input id="fn" v-model="name" class="mt-1 w-full rounded-lg border p-3">
    <label class="mt-3 block text-sm font-medium" for="nin">NIN</label>
    <input id="nin" v-model="nin" maxlength="14" class="mt-1 w-full rounded-lg border p-3 uppercase">
    <label class="mt-3 block text-sm font-medium" for="idp">Photo of your National ID</label>
    <input id="idp" type="file" accept="image/*" @change="idFile = $event.target.files[0]" class="mt-1 w-full text-sm">
    <label class="mt-3 block text-sm font-medium" for="sf">Selfie holding your ID</label>
    <input id="sf" type="file" accept="image/*" capture="user" @change="selfie = $event.target.files[0]" class="mt-1 w-full text-sm">
    <button :disabled="busy" @click="submit" class="mt-4 w-full rounded-xl bg-indigo p-3 font-semibold text-white disabled:opacity-50">
      {{ busy ? 'Uploading…' : 'Submit for review' }}</button>
    <p v-if="msg" role="status" class="mt-3 text-sm">{{ msg }}</p>
  </section>
</template>
