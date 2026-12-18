import { supabase } from './supabaseClient';

async function crmRequest(path, { method = 'GET', params = {}, body } = {}) {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const token = data?.session?.access_token;
  if (!token) throw new Error('Entre novamente na conta administrativa.');
  const query = new URLSearchParams(params);
  const queryString = query.toString();
  const response = await fetch(`${path}${queryString ? `?${queryString}` : ''}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const requestError = new Error(payload.error || 'Falha ao consultar o CRM.');
    requestError.status = response.status;
    requestError.payload = payload;
    throw requestError;
  }
  return payload;
}

const crmPath = '/api/meta/whatsapp/crm';
const tasksPath = '/api/meta/whatsapp/tasks';
const sendPath = '/api/meta/whatsapp/send';
const consentPath = '/api/meta/whatsapp/consent';
export function fetchWhatsAppCrmMetrics() { return crmRequest(crmPath, { params: { mode: 'metrics' } }); }
export function fetchWhatsAppCrmContacts({ q = '', segment = 'all', limit = 50, offset = 0 } = {}) {
  return crmRequest(crmPath, { params: { mode: 'contacts', q, segment, limit: String(limit), offset: String(offset) } });
}
export function fetchWhatsAppCrmHistory(contact) {
  return crmRequest(crmPath, { params: { mode: 'history', contact_id: contact?.contact_id || '', phone: contact?.phone_digits || '' } });
}
export function fetchWhatsAppCrmWaiting() { return crmRequest(crmPath, { params: { mode: 'waiting' } }); }
export function fetchAdminInsights() { return crmRequest(crmPath, { params: { mode: 'insights' } }); }
export function fetchWhatsAppCrmTasks({ status = 'pending', limit = 100 } = {}) {
  return crmRequest(tasksPath, { params: { status, limit: String(limit) } });
}
export function createWhatsAppCrmTask(task) { return crmRequest(tasksPath, { method: 'POST', body: task }); }
export function updateWhatsAppCrmTask(task) { return crmRequest(tasksPath, { method: 'PATCH', body: task }); }
export function sendWhatsAppCrmText({ phone, text, request_id, reward_id }) {
  return crmRequest(sendPath, { method: 'POST', body: { type: 'text', phone, text, request_id, ...(reward_id ? { reward_id } : {}) } });
}
export function prepareWhatsAppCrmReward({ phone, name, request_id }) {
  return crmRequest(sendPath, { method: 'POST', body: { type: 'reward-draft', phone, name, request_id } });
}
export function sendWhatsAppCrmRewards({ phone, name, request_id, reward_id }) {
  return crmRequest(sendPath, { method: 'POST', body: { type: 'reward', phone, name, request_id, ...(reward_id ? { reward_id } : {}) } });
}
export function checkWhatsAppCrmRewards(phone) {
  return crmRequest(sendPath, { params: { mode: 'reward-preflight', phone } });
}
export function setWhatsAppCrmMarketingConsent({ phone, name, marketing_opt_in, consent_confirmed = false }) {
  return crmRequest(consentPath, {
    method: 'POST',
    body: { phone, name, marketing_opt_in, consent_confirmed },
  });
}
