import { getServerSupabaseConfig } from './whatsappAdmin.js';

export function getCrmStoreConfig() {
  const { url, serviceRoleKey, anonKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) throw new Error('CRM server storage is not configured.');
  return { baseUrl: url.replace(/\/$/, ''), serviceRoleKey, anonKey };
}

export function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

export function canonicalPhone(value) {
  let phone = digits(value);
  if (phone.length === 10 || phone.length === 11) phone = `55${phone}`;
  // A Meta (wa_id) tira o 9º dígito do celular brasileiro: 55 + DDD + 8 dígitos.
  // Volta para a forma canônica 55 + DDD + 9 + 8 dígitos, para não duplicar contatos.
  if (phone.length === 12 && phone.startsWith('55')) {
    const subscriber = phone.slice(4);
    if (/^[6789]/.test(subscriber)) phone = `${phone.slice(0, 4)}9${subscriber}`;
  }
  return phone;
}

export function normalizedPhone(value) {
  return canonicalPhone(value);
}

export function safeText(value, max = 500) {
  return String(value || '').trim().slice(0, max);
}

export function postgrestUrl(baseUrl, table, params = {}) {
  const url = new URL(`/rest/v1/${table}`, baseUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  return url;
}

export async function crmStoreRequest(baseUrl, serviceRoleKey, table, {
  method = 'GET', params = {}, body, prefer, headers = {},
} = {}) {
  const response = await fetch(postgrestUrl(baseUrl, table, params), {
    method,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message || 'CRM storage request failed.');
    error.status = response.status;
    error.code = data?.code || null;
    throw error;
  }
  return { response, data };
}

export async function getContactByPhone(baseUrl, serviceRoleKey, phone) {
  const canonical = canonicalPhone(phone);
  const forms = [canonical];
  // Compat: contatos antigos gravados sem o 9º dígito (wa_id da Meta).
  if (canonical.length === 13 && canonical.startsWith('55') && canonical[4] === '9') {
    forms.push(`${canonical.slice(0, 4)}${canonical.slice(5)}`);
  }
  for (const form of forms) {
    const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_contacts', {
      params: {
        select: 'id,phone_digits,display_name,marketing_opt_in,marketing_opt_in_at,marketing_opt_out_at',
        phone_digits: `eq.${form}`,
        limit: 1,
      },
    });
    if (data?.[0]) return data[0];
  }
  return null;
}

export async function ensureContact(baseUrl, serviceRoleKey, phone, displayName = '') {
  const canonical = canonicalPhone(phone);
  await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_contacts', {
    method: 'POST',
    params: { on_conflict: 'phone_digits' },
    body: [{ phone_digits: canonical, ...(displayName ? { display_name: displayName } : {}) }],
    prefer: 'resolution=ignore-duplicates,return=minimal',
  });
  return getContactByPhone(baseUrl, serviceRoleKey, canonical);
}

export async function updateMessage(baseUrl, serviceRoleKey, idempotencyKey, changes) {
  const safeStatusFilters = {
    sent: 'eq.pending',
    failed: 'in.(pending,sent,unknown)',
    unknown: 'in.(pending,sent,unknown)',
  };
  const deliveryStatusFilter = safeStatusFilters[changes.delivery_status];
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    method: 'PATCH',
    params: {
      idempotency_key: `eq.${idempotencyKey}`,
      ...(deliveryStatusFilter ? { delivery_status: deliveryStatusFilter } : {}),
      select: 'id,meta_message_id,delivery_status,delivery_status_at',
    },
    body: changes,
    prefer: 'return=representation',
  });
  if (data?.[0]) return data[0];
  if (changes.delivery_status !== 'sent') return null;
  const current = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    params: {
      select: 'id,meta_message_id,delivery_status,delivery_status_at',
      idempotency_key: `eq.${idempotencyKey}`,
      limit: 1,
    },
  });
  return current.data?.[0] || null;
}

export async function linkMetaMessageId(baseUrl, serviceRoleKey, idempotencyKey, metaMessageId) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    method: 'PATCH',
    params: { idempotency_key: `eq.${idempotencyKey}`, select: 'id,meta_message_id,delivery_status,delivery_status_at' },
    body: { meta_message_id: metaMessageId },
    prefer: 'return=representation',
  });
  return data?.[0] || null;
}

export async function createOutboundMessage(baseUrl, serviceRoleKey, values) {
  const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
    method: 'POST',
    params: { select: 'id,meta_message_id,delivery_status,delivery_status_at,idempotency_key,reward_id' },
    body: values,
    prefer: 'return=representation',
  });
  return data?.[0] || null;
}
