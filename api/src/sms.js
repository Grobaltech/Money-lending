export async function sendSms(env, phone, message) {
  if (!env.AT_API_KEY || !env.AT_USERNAME) return;
  const body = new URLSearchParams({ username: env.AT_USERNAME, to: phone, message });
  await fetch('https://api.africastalking.com/version1/messaging', {
    method: 'POST', headers: { apiKey: env.AT_API_KEY, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
}
