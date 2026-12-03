import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

test('Rewards preflight valida consentimento, recompra e template sem escrita nem envio', async () => {
  const oldFetch = globalThis.fetch;
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    META_ADMIN_USER_ID: process.env.META_ADMIN_USER_ID,
    META_TOKEN_ENCRYPTION_KEY: process.env.META_TOKEN_ENCRYPTION_KEY,
  };
  const key = Buffer.alloc(32, 9);
  const iv = Buffer.alloc(12, 7);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update('synthetic-token-only'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const calls = [];
  Object.assign(process.env, {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
    SUPABASE_ANON_KEY: 'synthetic-anon-key',
    META_ADMIN_USER_ID: 'admin-test-user',
    META_TOKEN_ENCRYPTION_KEY: key.toString('base64'),
  });

  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method || 'GET';
    calls.push({ url, method });
    if (url.pathname === '/auth/v1/user') return response({ id: 'admin-test-user' });
    if (url.pathname.endsWith('/whatsapp_meta_connections')) return response([{
      waba_id: 'waba-synthetic', phone_number_id: 'phone-synthetic',
      access_token_ciphertext: ciphertext.toString('base64'),
      access_token_iv: iv.toString('base64'), access_token_tag: tag.toString('base64'),
    }]);
    if (url.pathname.endsWith('/whatsapp_crm_contacts')) return response([{
      id: 'contact-synthetic', phone_digits: '5534999990000', display_name: 'Cliente sintético',
      marketing_opt_in: true, marketing_opt_out_at: null,
    }]);
    if (url.pathname.endsWith('/orders')) {
      if (url.searchParams.get('select') === 'id,phone,phone_digits,name,created_at,order_number') {
        return response([{ id: 42, phone: '5534999990000', phone_digits: '5534999990000', name: 'Cliente', created_at: '2026-12-01T10:00:00Z' }]);
      }
      return response([
        { id: 41, created_at: '2026-11-01T10:00:00Z' },
        { id: 42, created_at: '2026-12-01T10:00:00Z' },
      ]);
    }
    if (url.pathname.endsWith('/loyalty_rewards')) return response([]);
    if (url.pathname.endsWith('/message_templates')) return response({ data: [{
      name: 'fluxo_rewards', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [
        { type: 'BODY', text: 'Olá {{1}}, você tem 15% OFF válido por 30 dias.' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE' }] },
      ],
    }] });
    throw new Error(`Unexpected synthetic request: ${url.pathname}`);
  };

  try {
    const { default: handler } = await import('../../../api/meta/whatsapp/send.js');
    const req = { method: 'GET', headers: { authorization: 'Bearer admin-test-session' }, query: { mode: 'reward-preflight', phone: '5534999990000' } };
    const result = { statusCode: null, payload: null };
    const res = {
      setHeader() { return this; },
      status(code) { result.statusCode = code; return this; },
      send(body) { result.payload = body; return this; },
    };
    await handler(req, res);
    assert.equal(result.statusCode, 200);
    assert.equal(result.payload.can_send, true);
    assert.equal(result.payload.checks.completed_purchases, 2);
    assert.equal(result.payload.checks.approved_template, true);
    assert.deepEqual(result.payload.blockers, []);
    assert.ok(calls.every((call) => call.method === 'GET'));
    assert.equal(calls.some((call) => call.url.pathname.endsWith('/messages')), false);
    assert.equal(calls.some((call) => call.url.pathname.endsWith('/loyalty_issue_reward')), false);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
