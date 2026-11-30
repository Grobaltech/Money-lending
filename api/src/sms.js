// Africa's Talking SMS. Silently skips if no key is configured (dev).
export async function sendSms(env, to, message) {
  if (!env.AT_API_KEY) return;
  const host = env.AT_USERNAME === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
  await fetch(`https://${host}/version1/messaging`, { method: 'POST',
    headers: { apiKey: env.AT_API_KEY, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: env.AT_USERNAME, to: '+' + to.replace(/^\+/, ''), message }) }).catch(() => {});
}
