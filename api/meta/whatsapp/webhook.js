import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalPhone } from '../../../server/whatsappCrmStore.js';

export const config = { api: { bodyParser: false, sizeLimit: '4mb' } };

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const BATCH_SIZE = 100;

export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!Buffer.isBuffer(rawBody) || !appSecret || typeof signatureHeader !== 'string') return false;
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;
  const actual = Buffer.from(match[1], 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function verifyChallenge(query, expectedToken) {
  if (!expectedToken || query?.['hub.mode'] !== 'subscribe' || typeof query?.['hub.verify_token'] !== 'string')
    return null;
  const actual = Buffer.from(query['hub.verify_token']);
  const expected = Buffer.from(expectedToken);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  return typeof query['hub.challenge'] === 'string' ? query['hub.challenge'] : null;
}

// Foto citada (2026-12-19, caso Freitas): quando o cliente responde
// citando uma mensagem (swipe-reply numa foto do álbum), a Meta manda
// message.context.id = wamid da mensagem citada (+ context.from e, em
// pergunta de catálogo, context.referred_product). Antes isso era
// descartado: o CRM guardava só "Quanto fica essa blusa" sem dizer
// QUAL foto — venda sem SKU, sem baixa. Agora o id citado vai como
// marcador no conteúdo (mesmo padrão do marcador de mídia de
// 2026-12-10, sem depender de DDL) e também no campo
// quoted_message_id (coluna da migration
// 20261219_whatsapp_quoted_message.sql; se a coluna ainda não existir,
// a persistência repete o insert sem ela — ver persistConversationMessages).
export function extractMessageContext(message) {
  const context = message?.context && typeof message.context === 'object' ? message.context : null;
  if (!context) return { quoted_message_id: null, referred_product: null };
  const quoted = String(context.id || '').trim().slice(0, 200);
  const rp = context.referred_product && typeof context.referred_product === 'object'
    ? context.referred_product : null;
  const referred = rp ? {
    catalog_id: String(rp.catalog_id || '').trim().slice(0, 80) || null,
    product_retailer_id: String(rp.product_retailer_id || '').trim().slice(0, 160) || null,
  } : null;
  return {
    quoted_message_id: quoted || null,
    referred_product: referred && (referred.catalog_id || referred.product_retailer_id) ? referred : null,
  };
}

function withContextMarkers(content, { quoted_message_id, referred_product }) {
  const markers = [];
  if (quoted_message_id) markers.push(`[citou mensagem id=${quoted_message_id}]`);
  if (referred_product) {
    const parts = [
      referred_product.catalog_id ? `catalog_id=${referred_product.catalog_id}` : null,
      referred_product.product_retailer_id ? `retailer_id=${referred_product.product_retailer_id}` : null,
    ].filter(Boolean).join(' ');
    markers.push(`[produto do catálogo ${parts}]`);
  }
  if (!markers.length) return content;
  return content ? `${markers.join('\n')}\n${content}` : markers.join('\n');
}

export function extractInboundMessages(payload) {
  const result = [];
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return result;

  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages') continue;
      const value = change?.value || {};
      const contacts = new Map(
        (Array.isArray(value.contacts) ? value.contacts : [])
          .map((contact) => [canonicalPhone(contact?.wa_id), contact])
          .filter(([phone]) => phone),
      );
      for (const message of Array.isArray(value.messages) ? value.messages : []) {
        const phoneDigits = canonicalPhone(message?.from);
        const messageId = String(message?.id || '').trim();
        if (!messageId || phoneDigits.length < 10 || phoneDigits.length > 15) continue;

        const contact = contacts.get(phoneDigits);
        const profileName = String(contact?.profile?.name || '').trim().slice(0, 200);
        const type = String(message?.type || 'unknown').slice(0, 40);
        const typedContent = message?.[type] || {};
        let content = type === 'text'
          ? typedContent?.body
          : (typedContent?.caption || null);
        if (typeof content === 'string') content = content.slice(0, 10000);
        else content = null;

        // Mídia (2026-12-10): a Meta entrega a mídia por id
        // (message.image.id, message.audio.id, ...). Sem guardar o id,
        // ninguém consegue baixar a mídia depois — era por isso que o
        // agente dizia que não via a foto nem ouvia o áudio. O id vai
        // no conteúdo como marcador (sem DDL, sem coluna nova), junto
        // com a legenda, para o pré-processamento baixar e analisar.
        // Só leitura da mídia que o cliente já mandou, via Cloud API
        // oficial; nada aqui muda configuração da Meta nem envia nada.
        const MEDIA_TYPES = new Set(['image', 'audio', 'video', 'document', 'sticker']);
        if (MEDIA_TYPES.has(type)) {
          const mediaId = String(typedContent?.id || '').trim();
          const mimeType = String(typedContent?.mime_type || '').trim().slice(0, 80);
          if (mediaId) {
            const marker = `[mídia ${type} id=${mediaId}${mimeType ? ` mime=${mimeType}` : ''}]`;
            content = content ? `${marker}\n${content}` : marker;
          }
        }

        const messageContext = extractMessageContext(message);
        content = withContextMarkers(content, messageContext);

        const rawTimestamp = Number(message?.timestamp);
        const messageAt = Number.isFinite(rawTimestamp) && rawTimestamp > 0
          ? new Date(rawTimestamp * 1000).toISOString()
          : new Date().toISOString();
        const referral = message?.referral && typeof message.referral === 'object'
          ? {
              source_type: String(message.referral.source_type || '').slice(0, 80) || null,
              source_id: String(message.referral.source_id || '').slice(0, 160) || null,
              source_url: String(message.referral.source_url || message.referral.url || '').slice(0, 1000) || null,
              headline: String(message.referral.headline || '').slice(0, 240) || null,
              body: String(message.referral.body || '').slice(0, 1000) || null,
              ctwa_clid: String(message.referral.ctwa_clid || '').slice(0, 500) || null,
            }
          : null;

        result.push({
          phone_digits: phoneDigits,
          profile_name: profileName || null,
          meta_message_id: messageId,
          message_type: type,
          content,
          message_at: messageAt,
          referral,
          quoted_message_id: messageContext.quoted_message_id,
          phone_number_id: String(value?.metadata?.phone_number_id || '').slice(0, 40) || null,
        });
      }
    }
  }
  return result;
}

export function extractOutboundEchoes(payload) {
  const result = [];
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return result;

  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'smb_message_echoes') continue;
      const value = change?.value || {};
      const contactsByPhone = new Map();
      const contactsByUserId = new Map();
      for (const contact of Array.isArray(value.contacts) ? value.contacts : []) {
        const phone = canonicalPhone(contact?.wa_id);
        if (phone) contactsByPhone.set(phone, contact);
        if (contact?.user_id) contactsByUserId.set(String(contact.user_id), contact);
      }

      for (const echo of Array.isArray(value.message_echoes) ? value.message_echoes : []) {
        const messageId = String(echo?.id || '').trim();
        const type = String(echo?.type || 'unknown').slice(0, 40);
        if (!messageId || type === 'edit' || type === 'revoke') continue;

        const phoneDigits = canonicalPhone(echo?.to) ||
          canonicalPhone(contactsByUserId.get(String(echo?.to_user_id || ''))?.wa_id);
        if (phoneDigits.length < 10 || phoneDigits.length > 15) continue;

        const contact = contactsByPhone.get(phoneDigits) || contactsByUserId.get(String(echo?.to_user_id || ''));
        const profileName = String(contact?.profile?.name || contact?.profile?.username || '').trim().slice(0, 200);
        const typedContent = echo?.[type] || {};
        const rawContent = type === 'text' ? typedContent?.body : typedContent?.caption;
        const labels = { image: 'Imagem', video: 'Vídeo', document: 'Documento', audio: 'Áudio', sticker: 'Figurinha', location: 'Localização', contacts: 'Contato' };
        let content = typeof rawContent === 'string' && rawContent.trim()
          ? rawContent.slice(0, 10000)
          : `[${labels[type] || 'Mensagem'} enviada pelo WhatsApp Business App]`;
        // Foto da equipe pelo app (caso Freitas): se o echo trouxer o id
        // da mídia, guarda no mesmo marcador do inbound pra dar pra
        // baixar depois. A Meta nem sempre entrega id/legenda no echo
        // de coexistence — sem id, fica só o rótulo (limite honesto).
        const MEDIA_TYPES = new Set(['image', 'audio', 'video', 'document', 'sticker']);
        if (MEDIA_TYPES.has(type)) {
          const mediaId = String(typedContent?.id || '').trim();
          const mimeType = String(typedContent?.mime_type || '').trim().slice(0, 80);
          if (mediaId) {
            const marker = `[mídia ${type} id=${mediaId}${mimeType ? ` mime=${mimeType}` : ''}]`;
            content = `${marker}\n${content}`;
          }
        }
        const messageContext = extractMessageContext(echo);
        content = withContextMarkers(content, messageContext);
        const rawTimestamp = Number(echo?.timestamp);
        const messageAt = Number.isFinite(rawTimestamp) && rawTimestamp > 0
          ? new Date(rawTimestamp * 1000).toISOString()
          : new Date().toISOString();

        result.push({
          phone_digits: phoneDigits,
          profile_name: profileName || null,
          meta_message_id: messageId,
          message_type: type,
          content,
          message_at: messageAt,
          referral: null,
          quoted_message_id: messageContext.quoted_message_id,
          phone_number_id: String(value?.metadata?.phone_number_id || '').slice(0, 40) || null,
        });
      }
    }
  }
  return result;
}

export function extractMessageStatuses(payload) {
  const result = [];
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return result;
  for (const entry of payload.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== 'messages') continue;
      const value = change?.value || {};
      for (const status of Array.isArray(value.statuses) ? value.statuses : []) {
        const metaMessageId = String(status?.id || '').trim();
        const deliveryStatus = String(status?.status || '').toLowerCase();
        if (!metaMessageId || !['sent', 'delivered', 'read', 'failed'].includes(deliveryStatus)) continue;
        const rawTimestamp = Number(status?.timestamp);
        const statusAt = Number.isFinite(rawTimestamp) && rawTimestamp > 0
          ? new Date(rawTimestamp * 1000).toISOString()
          : new Date().toISOString();
        const firstError = Array.isArray(status?.errors) ? status.errors[0] : null;
        result.push({
          meta_message_id: metaMessageId,
          delivery_status: deliveryStatus,
          delivery_status_at: statusAt,
          error_code: firstError?.code == null ? null : String(firstError.code).slice(0, 80),
          error_detail: String(firstError?.error_data?.details || firstError?.message || firstError?.title || '').slice(0, 500) || null,
        });
      }
    }
  }
  return [...new Map(result.map((status) => [`${status.meta_message_id}:${status.delivery_status}`, status])).values()];
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function serviceHeaders(prefer) {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(prefer ? { Prefer: prefer } : {}),
  };
}

async function postgrest(path, options = {}) {
  const response = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
    ...options,
    headers: { ...serviceHeaders(options.prefer), ...options.headers },
  });
  if (!response.ok) {
    console.error('[whatsapp-webhook] Supabase write failed', { status: response.status });
    throw new Error('CRM storage failed');
  }
  return response;
}

async function persistConversationMessages(messages, direction) {
  if (!messages.length) return { received: 0, stored: 0 };
  const uniqueMessages = [...new Map(messages.map((message) => [message.meta_message_id, message])).values()];
  const phones = [...new Set(uniqueMessages.map((message) => message.phone_digits))];
  const contactByPhone = new Map();

  for (let i = 0; i < phones.length; i += BATCH_SIZE) {
    const batchPhones = phones.slice(i, i + BATCH_SIZE);
    const batchMessages = uniqueMessages.filter((message) => batchPhones.includes(message.phone_digits));
    const bareContacts = batchPhones.map((phone_digits) => ({ phone_digits }));
    await postgrest('whatsapp_crm_contacts?on_conflict=phone_digits', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(bareContacts),
    });

    const namedContacts = [...new Map(
      batchMessages.filter((message) => message.profile_name)
        .map((message) => [message.phone_digits, { phone_digits: message.phone_digits, display_name: message.profile_name }]),
    ).values()];
    if (namedContacts.length) {
      await postgrest('whatsapp_crm_contacts?on_conflict=phone_digits', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(namedContacts),
      });
    }

    const filter = encodeURIComponent(`in.(${batchPhones.join(',')})`);
    const contactsResponse = await postgrest(`whatsapp_crm_contacts?select=id,phone_digits&phone_digits=${filter}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    const contacts = await contactsResponse.json();
    for (const contact of contacts) contactByPhone.set(contact.phone_digits, contact.id);

    const rows = batchMessages
      .filter((message) => contactByPhone.has(message.phone_digits))
      .map((message) => ({
        contact_id: contactByPhone.get(message.phone_digits),
        meta_message_id: message.meta_message_id,
        direction,
        message_type: message.message_type,
        content: message.content,
        message_at: message.message_at,
        referral: message.referral,
        quoted_message_id: message.quoted_message_id || null,
        phone_number_id: message.phone_number_id,
        ...(direction === 'outbound' ? { delivery_status: 'sent', delivery_status_at: message.message_at } : {}),
      }));
    if (rows.length) {
      try {
        await postgrest('whatsapp_crm_messages?on_conflict=meta_message_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify(rows),
        });
      } catch (error) {
        // Deploy antes da migration da coluna quoted_message_id não pode
        // perder mensagem: repete sem a coluna (o marcador no conteúdo
        // já guarda a citação; a migration faz o backfill depois).
        if (!rows.some((row) => row.quoted_message_id)) throw error;
        const stripped = rows.map(({ quoted_message_id, ...row }) => row);
        await postgrest('whatsapp_crm_messages?on_conflict=meta_message_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
          body: JSON.stringify(stripped),
        });
      }
    }
  }
  return { received: messages.length, stored: uniqueMessages.length };
}

async function persistMessageStatuses(statuses) {
  for (const status of statuses) {
    await postgrest('rpc/whatsapp_crm_record_message_status', {
      method: 'POST',
      body: JSON.stringify({
        p_meta_message_id: status.meta_message_id,
        p_status: status.delivery_status,
        p_status_at: status.delivery_status_at,
        p_error_code: status.error_code,
        p_error_detail: status.error_detail,
      }),
    });
  }
  return { statuses: statuses.length };
}

function queryOf(req) {
  if (req.query && Object.keys(req.query).length) return req.query;
  return Object.fromEntries(new URL(req.url || '/', 'https://localhost').searchParams.entries());
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method === 'GET') {
    const challenge = verifyChallenge(queryOf(req), process.env.META_WHATSAPP_VERIFY_TOKEN || '');
    if (challenge === null) return res.status(process.env.META_WHATSAPP_VERIFY_TOKEN ? 403 : 503).send('Webhook verification failed');
    return res.status(200).send(challenge);
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const appSecret = process.env.META_APP_SECRET || '';
  if (!appSecret || !SUPABASE_URL || !SERVICE_ROLE_KEY)
    return res.status(503).json({ error: 'WhatsApp webhook is not configured on the server.' });

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (error) {
    return res.status(error?.statusCode || 400).json({ error: 'Invalid webhook body.' });
  }
  const signature = req.headers['x-hub-signature-256'];
  if (!verifyMetaSignature(rawBody, signature, appSecret))
    return res.status(401).json({ error: 'Invalid webhook signature.' });

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON.' });
  }
  if (payload?.object !== 'whatsapp_business_account')
    return res.status(200).json({ ok: true, ignored: true });

  const extracted = extractInboundMessages(payload);
  const echoes = extractOutboundEchoes(payload);
  const statuses = extractMessageStatuses(payload);
  try {
    // Confirmação de número NÃO passa pelo webhook: a loja envia o
    // código pro WhatsApp do cliente e ele digita no site. Mensagem
    // recebida aqui é conversa normal, sempre.
    const inboundResult = await persistConversationMessages(extracted, 'inbound');
    const echoResult = await persistConversationMessages(echoes, 'outbound');
    await persistMessageStatuses(statuses);
    return res.status(200).json({
      ok: true,
      received: inboundResult.received + echoResult.received,
      stored: inboundResult.stored + echoResult.stored,
      statuses: statuses.length,
    });
  } catch {
    return res.status(500).json({ error: 'Could not persist WhatsApp event; Meta may retry.' });
  }
}
