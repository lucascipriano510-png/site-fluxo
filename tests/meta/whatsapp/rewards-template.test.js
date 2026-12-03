import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApprovedRewardsTemplate, sendWhatsAppRewardsTemplate } from '../../../server/whatsappCloudApi.js';

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

async function sendSyntheticRewardsTemplate(bodyText) {
  const oldFetch = globalThis.fetch;
  let messagePayload = null;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/message_templates')) {
      return response({ data: [{
        name: 'fluxo_rewards',
        language: 'pt_BR',
        status: 'APPROVED',
        category: 'MARKETING',
        components: [
          { type: 'BODY', text: bodyText },
          { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE' }] },
        ],
      }] });
    }
    if (url.pathname.endsWith('/messages')) {
      messagePayload = JSON.parse(options.body);
      return response({ messages: [{ id: 'wamid.synthetic-only' }] });
    }
    throw new Error(`Unexpected synthetic request: ${url.pathname}`);
  };

  try {
    const connection = { wabaId: 'waba.synthetic', phoneNumberId: 'phone.synthetic', accessToken: 'synthetic-only' };
    const template = await loadApprovedRewardsTemplate(connection);
    await sendWhatsAppRewardsTemplate(connection, template, {
      to: '5534999990000',
      name: 'Lucas',
      code: 'FLX-SYNTHETIC',
    });
    return { template, messagePayload };
  } finally {
    globalThis.fetch = oldFetch;
  }
}

test('template estático aprovado é enviado sem parâmetros de corpo', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate('Você tem 15% OFF válido por 30 dias.');
  assert.equal(template.bodyParameter, null);
  assert.deepEqual(messagePayload.template.components, [{
    type: 'button',
    sub_type: 'copy_code',
    index: 0,
    parameters: [{ type: 'coupon_code', coupon_code: 'FLX-SYNTHETIC' }],
  }]);
});

test('template com variável nomeada recebe o nome sem exigir {{1}}', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate('Olá {{nome}}, você tem 15% OFF válido por 30 dias.');
  assert.deepEqual(template.bodyParameter, { type: 'text', parameter_name: 'nome' });
  assert.deepEqual(messagePayload.template.components[0], {
    type: 'body',
    parameters: [{ type: 'text', parameter_name: 'nome', text: 'Lucas' }],
  });
});

test('template com variável posicional {{1}} continua recebendo o nome', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate('Olá {{1}}, você tem 15% OFF válido por 30 dias.');
  assert.deepEqual(template.bodyParameter, { type: 'text' });
  assert.deepEqual(messagePayload.template.components[0], {
    type: 'body',
    parameters: [{ type: 'text', text: 'Lucas' }],
  });
});
