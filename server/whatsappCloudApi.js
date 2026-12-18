import { createDecipheriv } from 'node:crypto';
import { getServerSupabaseConfig } from './whatsappAdmin.js';

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v25.0';
const TEMPLATE_NAME = 'fluxo_rewards';
const TEMPLATE_LANGUAGE = 'pt_BR';

export class WhatsAppCloudError extends Error {
  constructor(message, { status = 502, code = null, graphStatus = null } = {}) {
    super(message);
    this.name = 'WhatsAppCloudError';
    this.status = status;
    this.code = code;
    this.graphStatus = graphStatus;
  }
}

function decryptToken(row) {
  const key = Buffer.from(process.env.META_TOKEN_ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32) throw new WhatsAppCloudError('A chave de descriptografia da conexão não está configurada.', { status: 503 });
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(row.access_token_iv, 'base64'));
    decipher.setAuthTag(Buffer.from(row.access_token_tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(row.access_token_ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new WhatsAppCloudError('Não foi possível abrir a conexão WhatsApp armazenada.', { status: 503 });
  }
}

export async function loadConnectedWhatsApp() {
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) throw new WhatsAppCloudError('WhatsApp/Supabase não configurado no servidor.', { status: 503 });
  const endpoint = new URL('/rest/v1/whatsapp_meta_connections', url);
  endpoint.searchParams.set('select', 'business_id,waba_id,phone_number_id,access_token_ciphertext,access_token_iv,access_token_tag');
  endpoint.searchParams.set('status', 'eq.connected');
  endpoint.searchParams.set('order', 'connected_at.desc.nullslast');
  endpoint.searchParams.set('limit', '1');
  const response = await fetch(endpoint, {
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new WhatsAppCloudError('Não foi possível consultar a conexão WhatsApp.', { status: 503 });
  const [row] = await response.json();
  if (!row) throw new WhatsAppCloudError('Nenhuma conexão WhatsApp Cloud API ativa foi encontrada.', { status: 503, code: 'whatsapp_connection_missing' });
  return {
    wabaId: row.waba_id,
    phoneNumberId: row.phone_number_id,
    accessToken: decryptToken(row),
  };
}

export async function graphRequest(connection, path, { method = 'GET', body } = {}) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}${path}`);
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${connection.accessToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = payload?.error || {};
    const message = String(error.message || 'A API da Meta recusou o envio.').slice(0, 500);
    const details = typeof error.error_data?.details === 'string' ? error.error_data.details.trim().slice(0, 500) : '';
    const diagnosticMessage = details && !message.includes(details) ? `${message} [Meta: ${details}]`.slice(0, 950) : message;
    throw new WhatsAppCloudError(diagnosticMessage, {
      status: 502,
      code: error.code == null ? null : String(error.code),
      graphStatus: response.status,
    });
  }
  return payload;
}

const NAME_PARAMETER_NAMES = new Set(['name', 'nome', 'firstname', 'first_name', 'customername', 'customer_name', 'nome_cliente', 'cliente']);

function readNamedParameterNames(component, exampleField) {
  const entries = component?.example?.[exampleField];
  return Array.isArray(entries)
    ? entries.map((entry) => String(entry?.param_name || '').trim()).filter(Boolean)
    : [];
}

function readNameParameterSpecs(text, componentLabel, parameterFormat, exampleNames = []) {
  const matches = [...String(text || '').matchAll(/\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g)];
  const keys = matches.map((match) => match[1].trim());
  const format = String(parameterFormat || '').toLowerCase();
  if (format === 'named') {
    const names = keys.map((key, index) => (key && !/^\d+$/.test(key) ? key : exampleNames[index] || ''));
    if (names.some((name) => !name)) {
      throw new WhatsAppCloudError(`A Meta informa parâmetro NAMED no ${componentLabel}, mas o nome aprovado da variável não pôde ser determinado. Envio bloqueado para evitar nova rejeição.`, { status: 409, code: 'rewards_template_named_parameter_missing' });
    }
    if (names.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !NAME_PARAMETER_NAMES.has(name.toLowerCase()))) {
      throw new WhatsAppCloudError(`A variável NAMED de ${componentLabel} não corresponde ao nome do cliente.`, { status: 409, code: 'rewards_template_parameter_mismatch' });
    }
    return names.map((name) => ({ type: 'text', parameter_name: name }));
  }
  const hasEmptyParameter = keys.some((key) => !key);
  const namedKeys = keys.filter(Boolean);
  if (hasEmptyParameter && namedKeys.length) {
    throw new WhatsAppCloudError(`O template fluxo_rewards mistura variáveis vazias e nomeadas em ${componentLabel}.`, { status: 409, code: 'rewards_template_parameter_mismatch' });
  }
  if (namedKeys.some((key) => /^\d+$/.test(key) ? key !== '1' : !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !NAME_PARAMETER_NAMES.has(key.toLowerCase()))) {
    throw new WhatsAppCloudError(`As variáveis de ${componentLabel} do template fluxo_rewards não correspondem ao nome do cliente.`, { status: 409, code: 'rewards_template_parameter_mismatch' });
  }
  return keys.map((key) => ({
    type: 'text',
    ...(key && !/^\d+$/.test(key) ? { parameter_name: key } : {}),
  }));
}

function countTemplatePlaceholders(text) {
  return [...String(text || '').matchAll(/\{\{\s*[^{}\s][^{}]*?\s*\}\}/g)].length;
}

export async function loadApprovedRewardsTemplate(connection) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${connection.wabaId}/message_templates`);
  url.searchParams.set('name', TEMPLATE_NAME);
  url.searchParams.set('fields', 'name,status,language,category,parameter_format,components');
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${connection.accessToken}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = payload?.error || {};
    throw new WhatsAppCloudError(String(error.message || 'Não foi possível verificar o template na Meta.').slice(0, 500), {
      status: 502,
      code: error.code == null ? null : String(error.code),
      graphStatus: response.status,
    });
  }

  const templates = Array.isArray(payload.data) ? payload.data : [];
  const template = templates.find((item) => item.name === TEMPLATE_NAME && item.language === TEMPLATE_LANGUAGE);
  if (!template) throw new WhatsAppCloudError('O template fluxo_rewards em pt_BR ainda não está disponível na conta conectada.', { status: 409, code: 'rewards_template_missing' });
  if (template.status !== 'APPROVED' || template.category !== 'MARKETING') {
    throw new WhatsAppCloudError('O template fluxo_rewards precisa estar aprovado na categoria MARKETING.', { status: 409, code: 'rewards_template_not_approved' });
  }
  const components = Array.isArray(template.components) ? template.components : [];
  const headerComponent = components.find((component) => component.type === 'HEADER');
  const header = components.find((component) => component.type === 'HEADER' && component.format === 'TEXT');
  const bodyComponent = components.find((component) => component.type === 'BODY');
  const headerText = header?.text || '';
  const bodyText = bodyComponent?.text || '';
  const footerText = components.find((component) => component.type === 'FOOTER')?.text || '';
  const parameterFormat = String(template.parameter_format || '').toLowerCase();
  const headerParameters = readNameParameterSpecs(headerText, 'cabeçalho', parameterFormat, readNamedParameterNames(header, 'header_text_named_params'));
  const bodyParameters = readNameParameterSpecs(bodyText, 'corpo', parameterFormat, readNamedParameterNames(bodyComponent, 'body_text_named_params'));
  if (!/15\s*%/i.test(bodyText) || !/30\s*dias?/i.test(bodyText)) {
    throw new WhatsAppCloudError('O corpo aprovado do template fluxo_rewards precisa informar 15% OFF e validade de 30 dias.', { status: 409, code: 'rewards_template_terms_mismatch' });
  }
  const buttons = components.find((component) => component.type === 'BUTTONS')?.buttons || [];
  const copyCodeIndex = buttons.findIndex((button) => button.type === 'COPY_CODE');
  if (copyCodeIndex < 0) {
    throw new WhatsAppCloudError('O template fluxo_rewards precisa conter o botão COPY_CODE da Meta.', { status: 409, code: 'rewards_template_copy_button_missing' });
  }
  return {
    name: TEMPLATE_NAME,
    language: TEMPLATE_LANGUAGE,
    parameterFormat: template.parameter_format || null,
    copyCodeIndex,
    headerParameters,
    bodyParameters,
    bodyParameter: bodyParameters[0] || null,
    headerText,
    bodyText,
    footerText,
    templateDiagnostics: {
      graph_api_version: GRAPH_VERSION,
      parameter_format: template.parameter_format || null,
      body_parameter_names: bodyParameters.map((parameter) => parameter.parameter_name || null),
      component_types: components.map((component) => String(component.type || 'unknown')),
      header_format: headerComponent?.format || null,
      header_parameter_count: headerParameters.length,
      body_parameter_count: bodyParameters.length,
      footer_placeholder_count: countTemplatePlaceholders(footerText),
      button_types: buttons.map((button) => String(button.type || 'unknown')),
      copy_code_count: buttons.filter((button) => button.type === 'COPY_CODE').length,
      copy_code_index: copyCodeIndex,
    },
  };
}

export function describeRewardsTemplatePayload(template) {
  const components = [];
  const headerParameters = template.headerParameters || [];
  const bodyParameters = template.bodyParameters || (template.bodyParameter ? [template.bodyParameter] : []);
  if (headerParameters.length) {
    components.push({
      type: 'header',
      parameter_count: headerParameters.length,
      parameter_modes: headerParameters.map((parameter) => parameter.parameter_name ? 'named' : 'positional'),
    });
  }
  if (bodyParameters.length) {
    components.push({
      type: 'body',
      parameter_count: bodyParameters.length,
      parameter_modes: bodyParameters.map((parameter) => parameter.parameter_name ? 'named' : 'positional'),
    });
  }
  components.push({
    type: 'button',
    sub_type: 'copy_code',
    index: template.copyCodeIndex,
    parameter_count: 1,
    parameter_types: ['coupon_code'],
  });
  return components;
}

export function renderApprovedRewardsTemplate(template, name) {
  const customerName = typeof name === 'string' && name.trim() ? name.trim() : 'Cliente';
  const textComponents = [template.headerText, template.bodyText]
    .filter((componentText) => typeof componentText === 'string' && componentText.trim())
  const visibleText = textComponents.join('\n\n').replace(/\s+/g, ' ').toLowerCase();
  const footerText = typeof template.footerText === 'string' ? template.footerText.trim() : '';
  if (footerText && !visibleText.includes(footerText.replace(/\s+/g, ' ').toLowerCase())) textComponents.push(footerText);
  return textComponents
    .map((componentText) => componentText.replace(/\{\{\s*[^{}\s][^{}]*?\s*\}\}/g, customerName))
    .join('\n\n');
}

export function renderRewardsTemplatePreview(template, name) {
  return renderApprovedRewardsTemplate(template, name)
    .replace(/\}\}+[ \t]*$/gm, '')
    .trim();
}

export async function sendWhatsAppText(connection, { to, text }) {
  return graphRequest(connection, `/${connection.phoneNumberId}/messages`, {
    method: 'POST',
    body: {
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { preview_url: false, body: text },
    },
  });
}

export async function sendWhatsAppImage(connection, { to, imageUrl, caption }) {
  return graphRequest(connection, `/${connection.phoneNumberId}/messages`, {
    method: 'POST',
    body: {
      messaging_product: 'whatsapp',
      to,
      type: 'image',
      image: { link: imageUrl, ...(caption ? { caption } : {}) },
    },
  });
}

export async function sendWhatsAppRewardsTemplate(connection, template, { to, name, code }) {
  if (typeof code !== 'string' || [...code].length > 20) {
    throw new WhatsAppCloudError('O código do cupom deve ter no máximo 20 caracteres para o botão COPY_CODE da Meta.', { status: 409, code: 'rewards_coupon_code_too_long' });
  }
  const components = [];
  if (template.headerParameters?.length) {
    components.push({
      type: 'header',
      parameters: template.headerParameters.map((parameter) => ({ ...parameter, text: name })),
    });
  }
  const bodyParameters = template.bodyParameters || (template.bodyParameter ? [template.bodyParameter] : []);
  if (bodyParameters.length) {
    components.push({
      type: 'body',
      parameters: bodyParameters.map((parameter) => ({ ...parameter, text: name })),
    });
  }
  components.push({
    type: 'button',
    sub_type: 'copy_code',
    index: template.copyCodeIndex,
    parameters: [{ type: 'coupon_code', coupon_code: code }],
  });
  return graphRequest(connection, `/${connection.phoneNumberId}/messages`, {
    method: 'POST',
    body: {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: template.name,
        language: { code: template.language },
        components,
      },
    },
  });
}

// ---------------------------------------------------------------------
// Template de AUTENTICAÇÃO (código de confirmação, 2026-12-18, sim da
// Vitoria: "Liga então"). É a única categoria que a Meta aceita pra
// código de uso único e sai FORA da janela de 24h — cliente novo do
// site recebe sem precisar chamar a loja antes. Texto é fixo da Meta
// (não editável): "{{1}} é o seu código de verificação. Por segurança,
// não compartilhe este código." + rodapé "expira em 10 minutos" +
// botão copiar código. Custo Brasil R$ 0,035 por código entregue.
// ---------------------------------------------------------------------
export const AUTH_TEMPLATE_NAME = 'fluxo_codigo_acesso';
export const AUTH_TEMPLATE_LANGUAGE = 'pt_BR';
export const AUTH_TEMPLATE_EXPIRATION_MINUTES = 10;

// Payload de criação (POST /{waba_id}/message_templates). Formato
// conferido na doc da Meta: categoria authentication, corpo sem texto
// (só add_security_recommendation), rodapé só com
// code_expiration_minutes e botão OTP/COPY_CODE. TTL de entrega =
// validade do código (10 min): código que chegaria vencido não sai.
export function buildAuthTemplatePayload() {
  return {
    name: AUTH_TEMPLATE_NAME,
    language: AUTH_TEMPLATE_LANGUAGE,
    category: 'AUTHENTICATION',
    message_send_ttl_seconds: AUTH_TEMPLATE_EXPIRATION_MINUTES * 60,
    components: [
      { type: 'BODY', add_security_recommendation: true },
      { type: 'FOOTER', code_expiration_minutes: AUTH_TEMPLATE_EXPIRATION_MINUTES },
      {
        type: 'BUTTONS',
        buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copiar código' }],
      },
    ],
  };
}

// Payload de envio: o código vai DUAS vezes — parâmetro do corpo e
// parâmetro do botão. A Meta converte o botão OTP em botão URL, por
// isso o envio endereça sub_type 'url' (não 'copy_code', que é do
// botão de cupom de marketing) com parâmetro type 'text'.
export function buildAuthTemplateMessage({ to, code }) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: AUTH_TEMPLATE_NAME,
      language: { code: AUTH_TEMPLATE_LANGUAGE },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        {
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: code }],
        },
      ],
    },
  };
}

function publicAuthTemplate(template) {
  if (!template) return null;
  return {
    id: template.id ? String(template.id) : null,
    name: template.name || AUTH_TEMPLATE_NAME,
    language: template.language || AUTH_TEMPLATE_LANGUAGE,
    status: template.status || null,
    category: template.category || null,
    ...(template.rejected_reason ? { rejected_reason: String(template.rejected_reason).slice(0, 200) } : {}),
  };
}

export async function findAuthTemplate(connection) {
  const payload = await graphRequest(
    connection,
    `/${connection.wabaId}/message_templates?name=${AUTH_TEMPLATE_NAME}` +
      '&fields=id,name,status,language,category,rejected_reason,components',
  );
  const templates = Array.isArray(payload?.data) ? payload.data : [];
  return templates.find(
    (item) => item.name === AUTH_TEMPLATE_NAME && item.language === AUTH_TEMPLATE_LANGUAGE,
  ) || null;
}

export async function getAuthTemplateStatus(connection) {
  return publicAuthTemplate(await findAuthTemplate(connection));
}

// Submissão idempotente: se o template já existe (qualquer status),
// devolve o existente sem criar outro. Corrida/duplicidade recusada
// pela Meta também cai na consulta de volta.
export async function ensureAuthTemplate(connection) {
  const existing = await findAuthTemplate(connection);
  if (existing) return { created: false, template: publicAuthTemplate(existing) };
  try {
    const created = await graphRequest(connection, `/${connection.wabaId}/message_templates`, {
      method: 'POST',
      body: buildAuthTemplatePayload(),
    });
    const after = await findAuthTemplate(connection).catch(() => null);
    return {
      created: true,
      template: publicAuthTemplate(after) || {
        id: created?.id ? String(created.id) : null,
        name: AUTH_TEMPLATE_NAME,
        language: AUTH_TEMPLATE_LANGUAGE,
        status: created?.status || 'PENDING',
        category: created?.category || 'AUTHENTICATION',
      },
    };
  } catch (error) {
    const raced = await findAuthTemplate(connection).catch(() => null);
    if (raced) return { created: false, template: publicAuthTemplate(raced) };
    throw error;
  }
}

// Só envia se aprovado na categoria certa e com botão de código. O
// botão volta da Meta como OTP ou já convertido em URL — os dois são
// o botão copiar código; outro formato bloqueia o envio.
export async function loadApprovedAuthTemplate(connection) {
  const template = await findAuthTemplate(connection);
  if (!template) {
    throw new WhatsAppCloudError('O template fluxo_codigo_acesso ainda não existe na conta conectada.', {
      status: 409, code: 'auth_template_missing',
    });
  }
  if (template.status !== 'APPROVED' || template.category !== 'AUTHENTICATION') {
    throw new WhatsAppCloudError(
      `O template fluxo_codigo_acesso não está aprovado (status ${template.status || 'desconhecido'}).`,
      { status: 409, code: 'auth_template_not_approved' },
    );
  }
  const components = Array.isArray(template.components) ? template.components : [];
  const buttons = components.find((component) => component.type === 'BUTTONS')?.buttons || [];
  const hasCodeButton = buttons.some((button) => ['OTP', 'URL', 'COPY_CODE'].includes(String(button.type || '').toUpperCase()));
  if (!hasCodeButton) {
    throw new WhatsAppCloudError('O template fluxo_codigo_acesso aprovado não tem o botão de copiar código.', {
      status: 409, code: 'auth_template_button_missing',
    });
  }
  return publicAuthTemplate(template);
}

export async function sendWhatsAppAuthTemplate(connection, { to, code }) {
  if (!/^\d{6}$/.test(String(code || ''))) {
    throw new WhatsAppCloudError('Código de confirmação inválido para o template de autenticação.', {
      status: 409, code: 'auth_template_code_invalid',
    });
  }
  return graphRequest(connection, `/${connection.phoneNumberId}/messages`, {
    method: 'POST',
    body: buildAuthTemplateMessage({ to, code }),
  });
}
