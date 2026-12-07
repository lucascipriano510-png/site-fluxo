import test from 'node:test';
import assert from 'node:assert/strict';
import { graphRequest, loadApprovedRewardsTemplate, renderApprovedRewardsTemplate, renderRewardsTemplatePreview, sendWhatsAppRewardsTemplate } from '../../../server/whatsappCloudApi.js';

function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

async function sendSyntheticRewardsTemplate(bodyText, code = 'FLX-SYNTHETIC', { parameterFormat = null, namedParameterNames = [], customerName = 'Lucas' } = {}) {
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
        parameter_format: parameterFormat,
        components: [
          {
            type: 'BODY',
            text: bodyText,
            ...(namedParameterNames.length ? { example: { body_text_named_params: namedParameterNames.map((param_name) => ({ param_name, example: 'Lucas' })) } } : {}),
          },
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
      name: customerName,
      code,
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
  assert.equal(template.templateDiagnostics.body_parameter_count, 1);
  assert.deepEqual(messagePayload.template.components[0], {
    type: 'body',
    parameters: [{ type: 'text', parameter_name: 'nome', text: 'Lucas' }],
  });
});

test('nome corrigido pelo operador substitui a variável e mantém botão COPY_CODE no template', async () => {
  const { messagePayload } = await sendSyntheticRewardsTemplate(
    'Olá {{nome}}, você tem 15% OFF válido por 30 dias.',
    'FLX-SYNTHETIC',
    { customerName: 'Priscila' },
  );
  assert.deepEqual(messagePayload.template.components[0], {
    type: 'body',
    parameters: [{ type: 'text', parameter_name: 'nome', text: 'Priscila' }],
  });
  assert.deepEqual(messagePayload.template.components[1], {
    type: 'button',
    sub_type: 'copy_code',
    index: 0,
    parameters: [{ type: 'coupon_code', coupon_code: 'FLX-SYNTHETIC' }],
  });
});

test('template NAMED usa o param_name aprovado mesmo se o texto vier com marcador posicional', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate(
    'Olá {{1}}, você tem 15% OFF válido por 30 dias.',
    'FLX-SYNTHETIC',
    { parameterFormat: 'NAMED', namedParameterNames: ['nome_cliente'] },
  );
  assert.deepEqual(template.bodyParameter, { type: 'text', parameter_name: 'nome_cliente' });
  assert.equal(template.templateDiagnostics.parameter_format, 'NAMED');
  assert.deepEqual(messagePayload.template.components[0], {
    type: 'body',
    parameters: [{ type: 'text', parameter_name: 'nome_cliente', text: 'Lucas' }],
  });
});

test('template NAMED sem nome aprovado é bloqueado antes de chamar o endpoint de mensagens', async () => {
  const oldFetch = globalThis.fetch;
  let messageEndpointCalled = false;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/message_templates')) return response({ data: [{
      name: 'fluxo_rewards',
      language: 'pt_BR',
      status: 'APPROVED',
      category: 'MARKETING',
      parameter_format: 'NAMED',
      components: [
        { type: 'BODY', text: 'Olá {{1}}, você tem 15% OFF válido por 30 dias.' },
        { type: 'BUTTONS', buttons: [{ type: 'COPY_CODE' }] },
      ],
    }] });
    if (url.pathname.endsWith('/messages')) messageEndpointCalled = true;
    throw new Error('O endpoint de mensagens não deve ser chamado neste teste.');
  };
  try {
    await assert.rejects(
      loadApprovedRewardsTemplate({ wabaId: 'waba.synthetic', accessToken: 'synthetic-only' }),
      (error) => error.code === 'rewards_template_named_parameter_missing',
    );
    assert.equal(messageEndpointCalled, false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('template com variável posicional {{1}} continua recebendo o nome', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate('Olá {{1}}, você tem 15% OFF válido por 30 dias.');
  assert.deepEqual(template.bodyParameter, { type: 'text' });
  assert.deepEqual(messagePayload.template.components[0], {
    type: 'body',
    parameters: [{ type: 'text', text: 'Lucas' }],
  });
});

test('template com placeholder duplo vazio não envia parâmetro de corpo', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate('Olá, {{}}! Você tem 15% OFF válido por 30 dias.');
  assert.equal(template.bodyParameter, null);
  assert.equal(template.templateDiagnostics.body_parameter_count, 0);
  assert.deepEqual(messagePayload.template.components, [{
    type: 'button',
    sub_type: 'copy_code',
    index: 0,
    parameters: [{ type: 'coupon_code', coupon_code: 'FLX-SYNTHETIC' }],
  }]);
});

test('template NAMED com `{}` literal envia somente o botão COPY_CODE', async () => {
  const { template, messagePayload } = await sendSyntheticRewardsTemplate(
    'Olá, {}! Você tem 15% OFF válido por 30 dias.',
    'FLX-SYNTHETIC',
    { parameterFormat: 'NAMED' },
  );
  assert.equal(template.bodyParameter, null);
  assert.equal(template.templateDiagnostics.body_parameter_count, 0);
  assert.deepEqual(messagePayload.template.components, [{
    type: 'button',
    sub_type: 'copy_code',
    index: 0,
    parameters: [{ type: 'coupon_code', coupon_code: 'FLX-SYNTHETIC' }],
  }]);
});

test('prévia salva no histórico reproduz os componentes de texto aprovados e substitui a variável', () => {
  const content = renderApprovedRewardsTemplate({
    headerText: 'FLUXO REWARDS',
    bodyText: 'Olá, {{nome}}! Sua compra tem 15% OFF e validade de 30 dias.',
    footerText: 'Uso único e intransferível.',
  }, 'Lucas');
  assert.equal(content, 'FLUXO REWARDS\n\nOlá, Lucas! Sua compra tem 15% OFF e validade de 30 dias.\n\nUso único e intransferível.');
});

test('prévia preserva braces vazias e não repete rodapé já incluído no corpo', () => {
  const content = renderApprovedRewardsTemplate({
    bodyText: 'Olá, {}! Sua próxima compra conta com 15% OFF. Uso único, pessoal e intransferível. Não cumulativo.',
    footerText: 'Uso único, pessoal e intransferível. Não cumulativo.',
  }, 'Lucas');
  assert.equal(content, 'Olá, {}! Sua próxima compra conta com 15% OFF. Uso único, pessoal e intransferível. Não cumulativo.');
});

test('prévia CRM remove `}}` órfão no fim da linha sem alterar o renderer literal', () => {
  const template = {
    bodyText: 'Olá {{nome}}, você tem 15% OFF válido por 30 dias.}}',
    footerText: 'Use em até 30 dias.}}',
  };
  assert.equal(renderApprovedRewardsTemplate(template, 'Lucas'), 'Olá Lucas, você tem 15% OFF válido por 30 dias.}}\n\nUse em até 30 dias.}}');
  assert.equal(renderRewardsTemplatePreview(template, 'Lucas'), 'Olá Lucas, você tem 15% OFF válido por 30 dias.\n\nUse em até 30 dias.');
});

test('código amostra FLUXO15TESTE respeita o limite e vai no botão COPY_CODE', async () => {
  const { messagePayload } = await sendSyntheticRewardsTemplate('Você tem 15% OFF válido por 30 dias.', 'FLUXO15TESTE');
  assert.equal(messagePayload.template.components[0].parameters[0].coupon_code, 'FLUXO15TESTE');
});

test('código acima do limite do COPY_CODE é bloqueado localmente antes da chamada à Meta', async () => {
  const oldFetch = globalThis.fetch;
  let calledMeta = false;
  globalThis.fetch = async () => {
    calledMeta = true;
    throw new Error('A Meta não deve ser chamada neste teste sintético.');
  };
  try {
    await assert.rejects(
      sendWhatsAppRewardsTemplate(
        { wabaId: 'waba.synthetic', phoneNumberId: 'phone.synthetic', accessToken: 'synthetic-only' },
        { name: 'fluxo_rewards', language: 'pt_BR', copyCodeIndex: 0, bodyParameter: null },
        { to: '5534999990000', name: 'Lucas', code: 'FLX-B8950726BB1941ACAF0551DC' },
      ),
      (error) => error.code === 'rewards_coupon_code_too_long' && error.status === 409,
    );
    assert.equal(calledMeta, false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('erro Meta 132000 preserva o detalhe que identifica o componente divergente', async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    error: {
      message: '(#132000) Number of parameters does not match the expected number of params',
      code: 132000,
      error_data: { details: 'body: number of localizable_params (1) does not match expected number of params (2)' },
    },
  }, 400);
  try {
    await assert.rejects(
      graphRequest({ accessToken: 'synthetic-only' }, '/phone.synthetic/messages', { method: 'POST', body: {} }),
      (error) => error.code === '132000' && error.message.includes('body: number of localizable_params (1)') && error.message.includes('expected number of params (2)'),
    );
  } finally {
    globalThis.fetch = oldFetch;
  }
});
