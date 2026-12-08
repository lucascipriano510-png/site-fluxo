// =====================================================================
// FLUXO OUTLET — Rota do agente (Muse) para responder no WhatsApp.
// POST /api/meta/whatsapp/agent-send
//
// GET na mesma rota (sem segredo, sem PII) responde só {pending, count,
// oldest_wait_minutes}: diz se há conversa precisando de resposta do
// agente. É o gatilho que acorda o agente — fica aqui e não numa rota
// nova porque o plano Hobby da Vercel limita a 12 funções serverless.
//
// O Muse não tem login de admin da loja, então esta rota autentica com o
// mesmo segredo compartilhado da webhook-meta (header x-webhook-secret).
// Ela existe só para o piloto de atendimento do agente, com travas no
// servidor — mesmo que quem chame erre, a loja fica protegida:
//
//   1. Só responde dentro da janela de 24h da Meta (última mensagem do
//      cliente há menos de 24h). Fora dela, só template aprovado.
//   2. Só responde se a ÚLTIMA mensagem da conversa for do cliente.
//      Se a loja (ou o agente) já respondeu e o cliente não voltou, não
//      manda outra — sem interromper conversa humana em andamento.
//   3. Um envio pendente por contato (igual à rota de envio do painel).
//   4. Limite de envios DO AGENTE por contato por dia (15 de dia, 20 à
//      noite, quando não há ninguém na loja). Os envios da humana não
//      consomem o limite do agente.
//   5. Texto curto (máx. 1000 caracteres) e só texto.
//   6. Idempotência por request_id (UUID): repetir a chamada não duplica.
//
// A mensagem é registrada no CRM antes do envio e marcada sent/failed
// depois, igual à rota /api/meta/whatsapp/send.
//
// Foto: o corpo aceita também { image_url, caption } — a rota envia a
// imagem (URL pública) com a legenda. A foto responde à pergunta do
// cliente, ou complementa uma resposta do agente enviada há até 10 min
// (ex.: texto + foto do produto). A foto conta no limite diário junto
// com os textos.
// =====================================================================
import { getServerSupabaseConfig, sendJson } from '../../../server/whatsappAdmin.js';
import {
  WhatsAppCloudError,
  loadConnectedWhatsApp,
  sendWhatsAppImage,
  sendWhatsAppText,
} from '../../../server/whatsappCloudApi.js';
import {
  crmStoreRequest,
  getContactByPhone,
  linkMetaMessageId,
  normalizedPhone,
  safeText,
  updateMessage,
} from '../../../server/whatsappCrmStore.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const BUSINESS_WAIT_MS = 15 * 60 * 1000;
const FOLLOW_UP_MS = 10 * 60 * 1000;
const MAX_AGENT_PER_DAY = 15;
const MAX_AGENT_PER_DAY_OVERNIGHT = 20;
const TEST_PHONES = new Set(['5534998827471', '5534997944272']); // Números de teste (Vitoria e Lucas): o agente responde na hora, sem esperar 15 min.
const MAX_TEXT_LEN = 1000;
const MAX_IMAGE_URL_LEN = 2000;

function brtMinutes(date) {
  // America/Sao_Paulo é UTC-3 o ano todo (sem horário de verão desde 2019).
  return (date.getUTCHours() * 60 + date.getUTCMinutes() - 180 + 1440) % 1440;
}

function isOvernight(date) {
  const mins = brtMinutes(date);
  return mins >= 21 * 60 + 30 || mins < 8 * 60;
}

async function handlePending(res) {
  try {
    const { url, serviceRoleKey } = getServerSupabaseConfig();
    if (!url || !serviceRoleKey) return sendJson(res, 503, { pending: false, error: 'CRM not configured.' });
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
    // Telefones dos contatos com última mensagem inbound, para o número
    // de teste da Vitoria não esperar os 15 min (uma única query).
    const inboundIds = [...latestByContact.values()]
      .filter((row) => row.direction === 'inbound')
      .map((row) => row.contact_id);
    const phoneByContact = new Map();
    if (inboundIds.length > 0) {
      const { data: contacts } = await crmStoreRequest(url, serviceRoleKey, 'whatsapp_crm_contacts', {
        params: {
          select: 'id,phone_digits',
          id: `in.(${inboundIds.join(',')})`,
          limit: 100,
        },
      });
      for (const c of contacts || []) phoneByContact.set(c.id, c.phone_digits);
    }
    let count = 0;
    let oldestWaitMin = 0;
    for (const row of latestByContact.values()) {
      if (row.direction !== 'inbound') continue;
      const at = Date.parse(row.message_at);
      if (!Number.isFinite(at)) continue;
      const ageMs = now.getTime() - at;
      if (ageMs < 0 || ageMs > WINDOW_MS) continue;
      const isTest = TEST_PHONES.has(phoneByContact.get(row.contact_id));
      const due = overnight || ageMs >= BUSINESS_WAIT_MS || isTest;
      if (!due) continue;
      count += 1;
      oldestWaitMin = Math.max(oldestWaitMin, Math.floor(ageMs / 60000));
    }
    return sendJson(res, 200, { pending: count > 0, count, oldest_wait_minutes: oldestWaitMin, overnight });
  } catch (error) {
    console.error('[whatsapp-agent-pending] failed', error);
    return sendJson(res, 500, { pending: false, error: 'Não foi possível verificar conversas pendentes.' });
  }
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function agentSecret() {
  // Mesmo segredo da webhook-meta. Ele já circula no código do site
  // (src/lib/capi.js), então o fallback mantém o mesmo nível de sigilo
  // atual; o ideal é configurar META_WEBHOOK_SECRET no Vercel.
  return process.env.META_WEBHOOK_SECRET || 'METODOFLUXO';
}

function metaMessageId(payload) {
  const id = payload?.messages?.[0]?.id;
  return typeof id === 'string' && id.length <= 255 ? id : '';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method === 'GET') return handlePending(res);
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
  if ((req.headers['x-webhook-secret'] || '') !== agentSecret()) {
    return sendJson(res, 401, { error: 'Unauthorized.' });
  }

  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) return sendJson(res, 503, { error: 'Agent send is not configured on the server.' });

  const body = req.body || {};
  const requestId = String(body.request_id || '').trim();
  if (!UUID_RE.test(requestId)) return sendJson(res, 400, { error: 'request_id (UUID) é obrigatório.' });
  const phone = normalizedPhone(body.phone);
  if (!phone) return sendJson(res, 400, { error: 'Telefone inválido.' });
  const imageUrl = String(body.image_url || '').trim();
  const caption = safeText(body.caption || '', MAX_TEXT_LEN).trim();
  const text = safeText(body.text || '', MAX_TEXT_LEN).trim();
  if (imageUrl) {
    if (!/^https?:\/\/\S+$/.test(imageUrl) || imageUrl.length > MAX_IMAGE_URL_LEN) {
      return sendJson(res, 400, { error: 'image_url inválida (precisa ser uma URL http(s) pública).' });
    }
  } else if (!text || text.length > MAX_TEXT_LEN) {
    return sendJson(res, 400, { error: `Texto obrigatório, até ${MAX_TEXT_LEN} caracteres.` });
  }

  const baseUrl = url.replace(/\/$/, '');
  try {
    const connection = await loadConnectedWhatsApp();

    // Contato precisa existir e ter mensagem recente do cliente (janela 24h).
    const contact = await getContactByPhone(baseUrl, serviceRoleKey, phone);
    if (!contact) return sendJson(res, 409, { error: 'Contato não encontrado no CRM.' });
    const { data: lastRows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'direction,message_at',
        contact_id: `eq.${contact.id}`,
        order: 'message_at.desc',
        limit: 1,
      },
    });
    const { data: lastInboundRows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'message_at',
        contact_id: `eq.${contact.id}`,
        direction: 'eq.inbound',
        order: 'message_at.desc',
        limit: 1,
      },
    });
    const last = lastRows?.[0];
    const lastInboundAt = Date.parse(lastInboundRows?.[0]?.message_at || '');
    if (!Number.isFinite(lastInboundAt) || Date.now() - lastInboundAt > WINDOW_MS) {
      return sendJson(res, 409, { error: 'A janela de atendimento de 24 horas está fechada. Use um template aprovado pela Meta.' });
    }
    if (imageUrl) {
      // Foto: responde à pergunta do cliente, ou complementa uma resposta
      // do agente enviada há poucos minutos (ex.: texto + foto do produto).
      const lastAt = Date.parse(last?.message_at || '');
      const lastIsFollowUp = last?.direction === 'outbound' && Number.isFinite(lastAt) && Date.now() - lastAt <= FOLLOW_UP_MS;
      if (!last || (last.direction !== 'inbound' && !lastIsFollowUp)) {
        return sendJson(res, 409, { error: 'A última mensagem não é do cliente; nada a responder.' });
      }
    } else if (!last || last.direction !== 'inbound') {
      return sendJson(res, 409, { error: 'A última mensagem não é do cliente; nada a responder.' });
    }

    // Trava 3: envio pendente recente para este contato.
    const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: uncertain } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'id,delivery_status,message_at',
        contact_id: `eq.${contact.id}`,
        direction: 'eq.outbound',
        delivery_status: 'in.(pending,unknown)',
        message_at: `gte.${cutoff}`,
        order: 'message_at.desc',
        limit: 1,
      },
    });
    if (uncertain?.[0]) {
      return sendJson(res, 409, { error: 'Há um envio recente sem confirmação para este contato. Aguarde alguns minutos.' });
    }

    // Trava 4: limite de envios DO AGENTE por contato no dia. Os envios
    // da humana não consomem o limite do agente — senão, numa conversa
    // que a equipe já atendeu bastante, o agente não consegue assumir.
    // De dia: máx. 15 envios do agente (para caber as fotos de todas as opções). À noite (21:30–08:00), quando não
    // há ninguém na loja, o limite sobe para 20, para o agente conseguir
    // fechar a venda sozinho. As outras travas continuam valendo.
    // Números de teste (Vitoria e Lucas) são isentos do limite diário:
    // eles testam o agente e o limite só travaria os testes. O limite
    // continua valendo para clientes reais. As outras travas valem para todos.
    if (!TEST_PHONES.has(phone)) {
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      const { data: todayRows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
        params: {
          select: 'id',
          contact_id: `eq.${contact.id}`,
          direction: 'eq.outbound',
          sender: 'eq.agent',
          message_at: `gte.${dayStart.toISOString()}`,
          limit: 100,
        },
      });
      const overnightNow = isOvernight(new Date());
      const agentLimit = overnightNow ? MAX_AGENT_PER_DAY_OVERNIGHT : MAX_AGENT_PER_DAY;
      if ((todayRows || []).length >= agentLimit) {
        return sendJson(res, 409, { error: 'Limite diário de envios do agente para este contato atingido.' });
      }
    }

    // Idempotência: mesma request_id não envia duas vezes.
    const { data: existing } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: { select: 'id,delivery_status', idempotency_key: `eq.${requestId}`, limit: 1 },
    });
    if (existing?.[0]) return sendJson(res, 200, { ok: true, duplicate: true, message: existing[0] });

    const pending = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      method: 'POST',
      params: { select: 'id,delivery_status,idempotency_key' },
      body: {
        contact_id: contact.id,
        idempotency_key: requestId,
        direction: 'outbound',
        sender: 'agent',
        message_type: imageUrl ? 'image' : 'text',
        content: imageUrl ? (caption || '[foto do produto]') : text,
        message_at: new Date().toISOString(),
        phone_number_id: connection.phoneNumberId,
        delivery_status: 'pending',
      },
      prefer: 'return=representation',
    });
    const message = pending.data?.[0];
    if (!message?.id) throw new Error('Não foi possível registrar a mensagem antes do envio.');

    try {
      const result = imageUrl
        ? await sendWhatsAppImage(connection, { to: phone, imageUrl, caption })
        : await sendWhatsAppText(connection, { to: phone, text });
      const wamid = metaMessageId(result);
      if (!wamid) {
        await updateMessage(baseUrl, serviceRoleKey, requestId, {
          delivery_status: 'unknown',
          delivery_status_at: new Date().toISOString(),
          error_detail: 'A Meta não retornou o identificador de mensagem; o resultado do envio é incerto.',
        });
        return sendJson(res, 502, { error: 'A Meta não confirmou o identificador da mensagem.', delivery_status: 'unknown' });
      }
      const linked = await linkMetaMessageId(baseUrl, serviceRoleKey, requestId, wamid);
      if (!linked) throw new Error('A Meta aceitou a mensagem, mas não foi possível associar o identificador ao CRM.');
      const saved = await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'sent',
        delivery_status_at: new Date().toISOString(),
      });
      if (!saved) throw new Error('A Meta aceitou, mas não foi possível confirmar o registro do envio no CRM.');
      return sendJson(res, 200, { ok: true, message: saved });
    } catch (error) {
      if (error instanceof WhatsAppCloudError) {
        await updateMessage(baseUrl, serviceRoleKey, requestId, {
          delivery_status: 'failed',
          delivery_status_at: new Date().toISOString(),
          error_code: error.code,
          error_detail: error.message,
        }).catch(() => null);
        return sendJson(res, error.status, { error: `A mensagem não foi confirmada pela Meta: ${error.message}`, delivery_status: 'failed' });
      }
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'unknown',
        delivery_status_at: new Date().toISOString(),
        error_detail: String(error?.message || error),
      }).catch(() => null);
      throw error;
    }
  } catch (error) {
    console.error('[whatsapp-agent-send] failed', error);
    return sendJson(res, error?.status || 500, { error: error?.message || 'Não foi possível concluir o envio.' });
  }
}
