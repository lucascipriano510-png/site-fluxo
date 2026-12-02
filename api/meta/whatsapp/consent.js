import { requireMetaAdmin, sendJson } from '../../../server/whatsappAdmin.js';
import { crmStoreRequest, ensureContact, getCrmStoreConfig, digits } from '../../../server/whatsappCrmStore.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
  const admin = await requireMetaAdmin(req);
  if (!admin.ok) return sendJson(res, admin.status, { error: admin.error });

  const phone = digits(req.body?.phone);
  const enable = req.body?.marketing_opt_in === true;
  if (phone.length < 10 || phone.length > 15) return sendJson(res, 400, { error: 'Telefone inválido.' });
  if (enable && req.body?.consent_confirmed !== true) {
    return sendJson(res, 400, { error: 'Confirme que o opt-in promocional já foi obtido do cliente.' });
  }

  try {
    const { baseUrl, serviceRoleKey } = getCrmStoreConfig();
    const phoneDigits = phone.length === 10 || phone.length === 11 ? `55${phone}` : phone;
    const contact = await ensureContact(baseUrl, serviceRoleKey, phoneDigits, String(req.body?.name || '').trim().slice(0, 120));
    if (!contact) return sendJson(res, 503, { error: 'Não foi possível localizar o contato do CRM.' });
    const now = new Date().toISOString();
    const { data } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_contacts', {
      method: 'PATCH',
      params: {
        phone_digits: `eq.${phoneDigits}`,
        select: 'id,phone_digits,display_name,marketing_opt_in,marketing_opt_in_at,marketing_opt_out_at',
      },
      body: enable
        ? { marketing_opt_in: true, marketing_opt_in_at: now, marketing_opt_out_at: null, updated_at: now }
        : { marketing_opt_in: false, marketing_opt_out_at: now, updated_at: now },
      prefer: 'return=representation',
    });
    const updated = data?.[0];
    if (!updated) return sendJson(res, 503, { error: 'Não foi possível salvar a preferência promocional.' });
    return sendJson(res, 200, { ok: true, contact: updated });
  } catch (error) {
    console.error('[whatsapp-consent] request failed', { status: error?.status || null, code: error?.code || null });
    return sendJson(res, 503, { error: 'Não foi possível atualizar a preferência promocional agora.' });
  }
}
