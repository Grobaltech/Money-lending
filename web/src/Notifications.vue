<script setup>
import { ref, onMounted, onUnmounted } from 'vue';
import { supabase } from './supabase';
const props = defineProps({ session: Object });
const items = ref([]);
let channel;
onMounted(async () => {
  const { data } = await supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(5);
  items.value = data || [];
  channel = supabase.channel('notes').on('postgres_changes',
    { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${props.session.user.id}` },
    p => items.value.unshift(p.new)).subscribe();
});
onUnmounted(() => channel && supabase.removeChannel(channel));
</script>

<template>
  <ul v-if="items.length" class="mt-6 space-y-2" aria-live="polite">
    <li v-for="n in items" :key="n.id" class="rounded-xl border-l-4 border-mango bg-white p-3 text-sm shadow-sm">
      <p class="font-semibold">{{ n.title }}</p><p class="text-slate-600">{{ n.body }}</p>
    </li>
  </ul>
</template>
