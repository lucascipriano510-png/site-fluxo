// =====================================================================
// FLUXO OUTLET — GET /api/meta/whatsapp/agent-pending
//
// Endpoint público e sem PII: diz APENAS se há alguma conversa precisando
// de resposta do agente (e quantas). Não devolve telefone, nome ou
// conteúdo de mensagem. Existe para o gatilho que acorda o agente quando
// uma resposta está devida — sem credencial, sem expor o CRM.
//
// Regra (horário de America/Sao_Paulo, UTC-3 o ano todo):
//   - 21:30–08:00 (ninguém da loja online): qualquer inbound sem resposta
//     dentro de 24h já está devido.
//   - 08:00–21:30: inbound sem resposta há 15 minutos ou mais.
//   - Última mensagem outbound (humano ou agente já respondeu): não devido.
// =====================================================================
import { crmStoreRequest, getServerSupabaseConfig } from '../../../server/whatsappCrmStore.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const BUSINESS_WAIT_MS = 15 * 60 * 1000;

function brtMinutes(date) {
  return (date.getUTCHours() * 60 + date.getUTCMinutes() - 180 + 1440) % 1440;
}

function isOvernight(date) {
  const mins = brtMinutes(date);
  return mins >= 21 * 60 + 30 || mins < 8 * 60;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'GET') {
    res.status(405).setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send({ error: 'Method not allowed.' });
  }
  try {
    const { url, serviceRoleKey } = getServerSupabaseConfig();
    if (!url || !serviceRoleKey) {
      res.status(503).setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.send({ pending: false, error: 'CRM not configured.' });
    }
    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const { data } = await crmStoreRequest(url, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'contact_id,direction,message_at',
        message_at: `gte.${since}`,
        order: 'message_at.desc',
        limit: 500,
      },
    });
    const now = new Date();
    const overnight = isOvernight(now);
    const latestByContact = new Map();
    for (const row of data || []) {
      if (!latestByContact.has(row.contact_id)) latestByContact.set(row.contact_id, row);
    }
    let count = 0;
    let oldestWaitMin = 0;
    for (const row of latestByContact.values()) {
      if (row.direction !== 'inbound') continue;
      const at = Date.parse(row.message_at);
      if (!Number.isFinite(at)) continue;
      const ageMs = now.getTime() - at;
      if (ageMs < 0 || ageMs > WINDOW_MS) continue;
      const due = overnight || ageMs >= BUSINESS_WAIT_MS;
      if (!due) continue;
      count += 1;
      oldestWaitMin = Math.max(oldestWaitMin, Math.floor(ageMs / 60000));
    }
    res.status(200).setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send({ pending: count > 0, count, oldest_wait_minutes: oldestWaitMin, overnight });
  } catch (error) {
    console.error('[whatsapp-agent-pending] failed', error);
    res.status(500).setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send({ pending: false, error: 'Não foi possível verificar conversas pendentes.' });
  }
}
