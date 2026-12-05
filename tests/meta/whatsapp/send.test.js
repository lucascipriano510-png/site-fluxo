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

test('Rewards preflight permite contato com opt-in sem compras e template sem variável no corpo', async () => {
  const oldFetch = globalThis.fetch;
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    META_ADMIN_USER_ID: process.env.META_ADMIN_USER_ID,
    META_TOKEN_ENCRYPTION_KEY: process.env.META_TOKEN_ENCRYPTION_KEY,
    META_GRAPH_VERSION: process.env.META_GRAPH_VERSION,
    VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
  };
  const key = Buffer.alloc(32, 9);
  const iv = Buffer.alloc(12, 7);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update('synthetic-token-only'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const calls = [];
  let activeRewards = [];
  let previousRewardSendStatus = null;
  Object.assign(process.env, {
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
    SUPABASE_ANON_KEY: 'synthetic-anon-key',
    META_ADMIN_USER_ID: 'admin-test-user',
    META_TOKEN_ENCRYPTION_KEY: key.toString('base64'),
    META_GRAPH_VERSION: 'v25.0',
    VERCEL_GIT_COMMIT_SHA: '0123456789abcdef0123456789abcdef01234567',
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
      return response([]);
    }
    if (url.pathname.endsWith('/loyalty_rewards')) return response(activeRewards);
    if (url.pathname.endsWith('/whatsapp_crm_messages')) {
      const statusFilter = url.searchParams.get('delivery_status') || '';
      return response(previousRewardSendStatus && statusFilter.includes(previousRewardSendStatus)
        ? [{ id: 'message-previous', reward_id: 'reward-synthetic', delivery_status: previousRewardSendStatus }]
        : []);
    }
    if (url.pathname.endsWith('/message_templates')) return response({ data: [{
      name: 'fluxo_rewards', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      parameter_format: 'positional',
      components: [
        { type: 'BODY', text: 'Você tem 15% OFF válido por 30 dias.' },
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
    assert.equal(result.payload.checks.completed_order, false);
    assert.equal(result.payload.checks.completed_purchases, 0);
    assert.equal(result.payload.checks.approved_template, true);
    assert.deepEqual(result.payload.blockers, []);
    assert.equal(result.payload.template_diagnostics.build_commit, '0123456789ab');
    assert.equal(result.payload.template_diagnostics.graph_api_version, 'v25.0');
    assert.equal(result.payload.template_diagnostics.parameter_format, 'positional');
    assert.equal(result.payload.template_diagnostics.body_parameter_count, 0);
    const templateRequest = calls.find((call) => call.url.pathname.endsWith('/message_templates'));
    assert.ok(templateRequest.url.searchParams.get('fields').split(',').includes('parameter_format'));
    assert.deepEqual(result.payload.template_diagnostics.outgoing_components, [{
      type: 'button',
      sub_type: 'copy_code',
      index: 0,
      parameter_count: 1,
      parameter_types: ['coupon_code'],
    }]);
    assert.ok(calls.every((call) => call.method === 'GET'));
    assert.equal(calls.some((call) => call.url.pathname.endsWith('/messages')), false);
    assert.equal(calls.some((call) => call.url.pathname.endsWith('/loyalty_issue_reward')), false);

    activeRewards = [{ id: 'reward-synthetic', code: 'FLX-B8950726BB1941ACAF0551DC', status: 'ACTIVE' }];
    const retryResult = { statusCode: null, payload: null };
    const retryRes = {
      setHeader() { return this; },
      status(code) { retryResult.statusCode = code; return this; },
      send(body) { retryResult.payload = body; return this; },
    };
    await handler(req, retryRes);
    assert.equal(retryResult.statusCode, 200);
    assert.equal(retryResult.payload.can_send, false);
    assert.ok(retryResult.payload.blockers.some((blocker) => blocker.includes('20 caracteres')));
    assert.equal(calls.some((call) => call.url.pathname.endsWith('/loyalty_issue_reward')), false);

    activeRewards = [{
      id: 'reward-synthetic', code: 'FLUXO15TESTE', status: 'ACTIVE',
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    }];
    previousRewardSendStatus = 'sent';
    const resendResult = { statusCode: null, payload: null };
    const resendRes = {
      setHeader() { return this; },
      status(code) { resendResult.statusCode = code; return this; },
      send(body) { resendResult.payload = body; return this; },
    };
    await handler(req, resendRes);
    assert.equal(resendResult.statusCode, 200);
    assert.equal(resendResult.payload.can_send, true);
    assert.equal(resendResult.payload.checks.previous_send, false);
    assert.ok(calls.some((call) => call.url.pathname.endsWith('/whatsapp_crm_messages')
      && call.url.searchParams.get('delivery_status') === 'in.(pending,unknown)'));

    previousRewardSendStatus = 'unknown';
    const uncertainResult = { statusCode: null, payload: null };
    const uncertainRes = {
      setHeader() { return this; },
      status(code) { uncertainResult.statusCode = code; return this; },
      send(body) { uncertainResult.payload = body; return this; },
    };
    await handler(req, uncertainRes);
    assert.equal(uncertainResult.statusCode, 200);
    assert.equal(uncertainResult.payload.can_send, false);
    assert.equal(uncertainResult.payload.checks.previous_send, true);
    assert.ok(uncertainResult.payload.blockers.some((blocker) => blocker.includes('sem confirmação')));
  } finally {
    globalThis.fetch = oldFetch;
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
