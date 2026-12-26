import { getServerSupabaseConfig, requireMetaAdmin, sendJson } from '../../server/whatsappAdmin.js';
import {
  dispatchOrderNotifications,
  isFulfillmentStage,
} from '../../server/orderNotifications.js';
import {
  buildVerificationLinkUrl,
  generateVerificationLinkToken,
  hashVerificationLinkToken,
  isMissingVerificationLinksTable,
  verificationLinkExpiresAt,
} from '../../server/verificationLink.js';

// Pagamento + kanban entram no select: o painel mostra pago/método/
// valor/hora e a etapa (recebido/separado/pronto_retirada/enviado/
// entregue) sem chamada extra.
const ADMIN_SELECT = 'id,order_number,name,phone,phone_digits,items,value,status,created_at,updated_at,store_id,meta_purchase_event_id,meta_purchase_sent_at,fbp,fbc,client_ua,src_url,utm,sales_channel,payment_status,payment_method,payment_amount,paid_at,fulfillment_status,separated_at,ready_at,shipped_at,delivered_at,fulfillment_updated_at';

function headers(key, prefer) {
  return { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) };
}

async function rest(path, key, options = {}) {
  const { prefer, ...requestOptions } = options;
  const response = await fetch(`${process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL}/rest/v1/${path}`, {
    ...requestOptions,
    headers: { ...headers(key, prefer), ...requestOptions.headers },
    cache: 'no-store',
  });
  const text = await response.text();
  if (!response.ok) {
    console.error('[admin-orders] Supabase request failed', { status: response.status, path: path.split('?')[0] });
    let payload = {};
    try { payload = text ? JSON.parse(text) : {}; } catch { /* resposta não JSON */ }
    const databaseMessage = [payload.message, payload.details, payload.hint].filter(Boolean).join(' ');
    if (/estoque insuficiente/i.test(databaseMessage)) {
      throw new Error('Estoque insuficiente: o pedido não foi confirmado e nenhuma baixa foi feita. Confira a peça e o tamanho antes de falar com o cliente.');
    }
    const error = new Error('Não foi possível concluir a operação de pedidos.');
    // Código nomeado da RPC (ex.: order_not_paid) pra mapear a resposta
    // sem vazar a mensagem crua do banco pro cliente.
    error.databaseMessage = databaseMessage;
    error.status = response.status;
    error.code = payload.code || null;
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

function safeId(value) {
  const id = String(value || '').trim();
  return /^[1-9]\d{0,18}$/.test(id) ? id : '';
}

function safeItems(input) {
  if (!Array.isArray(input) || !input.length || input.length > 100) throw new Error('Itens de venda inválidos.');
  return input.map((item) => {
    const id = Number(item?.id);
    const qty = Number(item?.qty ?? item?.quantity ?? 1);
    const price = Number(item?.price ?? 0);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(qty) || qty <= 0 || qty > 1000 || !Number.isFinite(price) || price < 0) {
      throw new Error('Produto, quantidade ou preço inválido.');
    }
    return {
      id, name: String(item?.name || 'Produto').slice(0, 200), sku: String(item?.sku || '').slice(0, 100),
      price, size: String(item?.size || 'U').slice(0, 40), qty, image: String(item?.image || '').slice(0, 2000),
    };
  });
}


// A RPC grava os itens como vêm; sem image o admin mostra foto genérica
// (defeito apontado em 2026-12-26). Completa a foto a partir de products.
async function enrichItemsImage(items, serviceRoleKey) {
  const missing = items.filter((item) => !item.image);
  if (!missing.length) return items;
  try {
    const ids = [...new Set(missing.map((item) => item.id))];
    const products = await rest(
      `products?select=id,sku,name,image&id=in.(${ids.join(',')})`,
      serviceRoleKey,
    );
    const byId = new Map((products || []).map((p) => [Number(p.id), p]));
    return items.map((item) => {
      const product = byId.get(item.id);
      if (!product) return item;
      return {
        ...item,
        image: item.image || String(product.image || '').slice(0, 2000),
        sku: item.sku || String(product.sku || '').slice(0, 100),
        name: item.name && item.name !== 'Produto' ? item.name : String(product.name || item.name).slice(0, 200),
      };
    });
  } catch (error) {
    console.error('[admin-orders] foto do item não completada', { message: error?.message });
    return items;
  }
}

function unwrapRows(result) {
  return Array.isArray(result) ? (result[0] || null) : result;
}

function safeUuid(value) {
  const id = String(value || '').trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id : '';
}

// ── Link de confirmação manual (fila da equipe) ─────────────────────
// Cliente pediu no site (pending) ou já tem link gerado (sent); a
// equipe gera/regenera o link aqui e manda manualmente no WhatsApp.
// O token cru só existe nesta resposta, uma vez: no banco vai só o
// sha256 (token_hash) e nada aqui loga token/link. Sem a migration,
// a lista volta vazia com not_configured em vez de quebrar o admin.
const LINK_SELECT = 'id,account_id,phone,status,requested_at,sent_at,expires_at,created_at,updated_at';

function shapeVerificationLink(row, account) {
  return {
    id: row.id,
    account_id: row.account_id,
    name: account?.name || '',
    phone: row.phone || account?.phone || '',
    status: row.status,
    requested_at: row.requested_at,
    sent_at: row.sent_at,
    expires_at: row.expires_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function listVerificationLinks(serviceRoleKey) {
  const filter = 'status=in.(pending,sent)&order=requested_at.desc&limit=100';
  try {
    const rows = await rest(
      `site_verification_links?select=${encodeURIComponent(`${LINK_SELECT},site_accounts(name,phone,phone_verified_at)`)}&${filter}`,
      serviceRoleKey,
    );
    return {
      links: (rows || []).map((row) => shapeVerificationLink(row, row.site_accounts)),
      not_configured: false,
    };
  } catch (error) {
    if (isMissingVerificationLinksTable(error)) return { links: [], not_configured: true };
    // Embed indisponível (FK/relacionamento): busca as contas à parte.
    let rows;
    try {
      rows = await rest(
        `site_verification_links?select=${encodeURIComponent(LINK_SELECT)}&${filter}`,
        serviceRoleKey,
      );
    } catch (fallbackError) {
      if (isMissingVerificationLinksTable(fallbackError)) return { links: [], not_configured: true };
      throw fallbackError;
    }
    const ids = [...new Set((rows || []).map((row) => String(row.account_id)).filter((id) => /^[A-Za-z0-9-]+$/.test(id)))];
    let accounts = [];
    if (ids.length) {
      const inList = encodeURIComponent(`in.(${ids.map((id) => `"${id}"`).join(',')})`);
      accounts = await rest(
        `site_accounts?select=id,name,phone,phone_verified_at&id=${inList}`,
        serviceRoleKey,
      ) || [];
    }
    const byId = new Map(accounts.map((account) => [String(account.id), account]));
    return {
      links: (rows || []).map((row) => shapeVerificationLink(row, byId.get(String(row.account_id)))),
      not_configured: false,
    };
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const admin = await requireMetaAdmin(req);
  if (!admin.ok) return sendJson(res, admin.status, { error: admin.error });
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) return sendJson(res, 503, { error: 'Pedidos administrativos não configurados no servidor.' });

  try {
    const base = url.replace(/\/$/, '');
    if (req.method === 'GET') {
      const mode = String(req.query?.mode || 'list');
      if (mode === 'verification_links') {
        return sendJson(res, 200, await listVerificationLinks(serviceRoleKey));
      }
      if (mode === 'purchase_event') {
        const id = safeId(req.query?.id);
        if (!id) return sendJson(res, 400, { error: 'Pedido inválido.' });
        const rows = await rest(`orders?select=id,meta_purchase_event_id&id=eq.${id}&limit=1`, serviceRoleKey);
        return rows?.length ? sendJson(res, 200, rows[0]) : sendJson(res, 404, { error: 'Pedido não encontrado.' });
      }
      const limit = Math.min(1000, Math.max(1, Number.parseInt(req.query?.limit, 10) || 1000));
      const offset = Math.max(0, Number.parseInt(req.query?.offset, 10) || 0);
      const rows = await rest(`orders?select=${encodeURIComponent(ADMIN_SELECT)}&order=created_at.desc&limit=${limit + 1}&offset=${offset}`, serviceRoleKey);
      const orders = rows || [];
      return sendJson(res, 200, { orders: orders.slice(0, limit), has_more: orders.length > limit });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const action = String(body.action || '');
      if (action === 'manual_sale') {
        const requestId = String(body.request_id || '');
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
          return sendJson(res, 400, { error: 'Identificador da venda inválido.' });
        }
        const name = String(body.name || '').trim().slice(0, 200);
        const phone = String(body.phone || '').replace(/\D/g, '');
        const value = Number(body.value);
        const orderNumber = String(body.order_number || '').trim().slice(0, 40);
        if (name.length < 1 || phone.length < 10 || phone.length > 15 || !Number.isFinite(value) || value <= 0 || !orderNumber) {
          return sendJson(res, 400, { error: 'Dados da venda inválidos.' });
        }
        const items = await enrichItemsImage(safeItems(body.items), serviceRoleKey);
        const result = await rest('rpc/fluxo_create_whatsapp_sale', serviceRoleKey, {
          method: 'POST', body: JSON.stringify({
            p_request_id: requestId,
            p_name: name, p_phone: phone, p_items: items, p_value: value,
            p_order_number: orderNumber, p_decrement_stock: body.decrement_stock !== false,
          }),
        });
        const order = unwrapRows(result);
        if (!order) throw new Error('A venda não foi registrada.');
        return sendJson(res, 201, order);
      }
      if (action === 'verification_link_generate' || action === 'verification_link_cancel') {
        const linkId = safeUuid(body.id);
        if (!linkId) return sendJson(res, 400, { error: 'Pedido de confirmação inválido.' });
        let rows;
        try {
          rows = await rest(
            `site_verification_links?select=${encodeURIComponent(LINK_SELECT)}&id=eq.${linkId}&limit=1`,
            serviceRoleKey,
          );
        } catch (error) {
          if (isMissingVerificationLinksTable(error)) {
            return sendJson(res, 503, {
              error: 'Link de confirmação ainda não configurado (migration pendente).',
              code: 'verification_not_configured',
            });
          }
          throw error;
        }
        const linkRow = rows?.[0];
        if (!linkRow) return sendJson(res, 404, { error: 'Pedido de confirmação não encontrado.' });

        if (action === 'verification_link_cancel') {
          if (!['pending', 'sent'].includes(linkRow.status)) {
            return sendJson(res, 200, { ok: true, id: linkId, status: linkRow.status });
          }
          const cancelled = await rest(
            `site_verification_links?id=eq.${linkId}&status=in.(pending,sent)&select=id,status`,
            serviceRoleKey,
            {
              method: 'PATCH',
              body: JSON.stringify({ status: 'cancelled', updated_at: new Date().toISOString() }),
              prefer: 'return=representation',
            },
          );
          const status = cancelled?.[0]?.status || 'cancelled';
          return sendJson(res, 200, { ok: true, id: linkId, status });
        }

        // Gerar/regenerar: só pedido ativo. Regenerar sobrescreve o
        // hash, então o link anterior morre na hora.
        if (!['pending', 'sent'].includes(linkRow.status)) {
          return sendJson(res, 409, {
            error: 'Esse pedido já foi encerrado. Se o cliente ainda precisa confirmar, ele pede de novo no site.',
            code: 'verification_link_closed',
          });
        }
        const accountRows = await rest(
          `site_accounts?select=id,name,phone,phone_verified_at&id=eq.${encodeURIComponent(String(linkRow.account_id))}&limit=1`,
          serviceRoleKey,
        );
        const account = accountRows?.[0];
        if (!account) return sendJson(res, 404, { error: 'Conta do pedido não encontrada.' });
        if (account.phone_verified_at) {
          return sendJson(res, 409, {
            error: 'Esse número já está confirmado na conta. Não precisa mandar link.',
            code: 'already_verified',
          });
        }
        const token = generateVerificationLinkToken();
        const now = new Date();
        const expiresAt = verificationLinkExpiresAt(now.getTime());
        const updated = await rest(
          `site_verification_links?id=eq.${linkId}&status=in.(pending,sent)&select=id,status,sent_at,expires_at`,
          serviceRoleKey,
          {
            method: 'PATCH',
            body: JSON.stringify({
              token_hash: hashVerificationLinkToken(token),
              status: 'sent',
              sent_at: now.toISOString(),
              expires_at: expiresAt,
              updated_at: now.toISOString(),
            }),
            prefer: 'return=representation',
          },
        );
        if (!updated?.length) {
          return sendJson(res, 409, {
            error: 'Esse pedido mudou agora há pouco. Atualiza a lista e tenta de novo.',
            code: 'verification_link_changed',
          });
        }
        // O link volta UMA vez pra equipe copiar e mandar no WhatsApp
        // do cliente. Nunca logar token/link.
        return sendJson(res, 200, {
          ok: true,
          id: linkId,
          status: 'sent',
          link: buildVerificationLinkUrl(process.env.SITE_URL, token),
          phone: linkRow.phone || account.phone,
          name: account.name || '',
          expires_at: expiresAt,
        });
      }
      const id = safeId(body.id);
      if (!id) return sendJson(res, 400, { error: 'Pedido inválido.' });
      if (action === 'confirm_sale' || action === 'cancel') {
        const fn = action === 'confirm_sale' ? 'fluxo_confirm_order_sale' : 'fluxo_cancel_order';
        const result = await rest(`rpc/${fn}`, serviceRoleKey, { method: 'POST', body: JSON.stringify({ p_order_id: id }) });
        const order = unwrapRows(result);
        if (!order) throw new Error('Não foi possível atualizar o pedido.');
        return sendJson(res, 200, order);
      }
      if (action === 'mark_purchase_sent') {
        const eventId = String(body.event_id || '').trim();
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(eventId)) return sendJson(res, 400, { error: 'Identificador Meta inválido.' });
        const rows = await rest(`orders?id=eq.${id}&select=id,meta_purchase_event_id&meta_purchase_event_id=is.null`, serviceRoleKey, {
          method: 'PATCH', body: JSON.stringify({ meta_purchase_event_id: eventId, meta_purchase_sent_at: new Date().toISOString() }), prefer: 'return=representation',
        });
        if (!rows?.length) {
          const existing = await rest(`orders?id=eq.${id}&select=id,meta_purchase_event_id&limit=1`, serviceRoleKey);
          if (!existing?.length) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
          return sendJson(res, 200, existing[0]);
        }
        return sendJson(res, 200, rows[0]);
      }
      return sendJson(res, 400, { error: 'Ação inválida.' });
    }

    if (req.method === 'PATCH') {
      const body = typeof req.body === 'object' && req.body ? req.body : {};
      const id = safeId(body.id);
      const field = String(body.field || '');
      if (!id) return sendJson(res, 400, { error: 'Pedido inválido.' });
      if (field === 'fulfillment') {
        // Kanban: {id, field:'fulfillment', value:stage}. A RPC é a
        // autoridade (só pago avança além de recebido, timestamps,
        // evento, fila de notificação do cliente). Depois dispara o
        // dispatcher best-effort: falha de WhatsApp NÃO desfaz a etapa.
        const stage = String(body.value || '');
        if (!isFulfillmentStage(stage)) return sendJson(res, 400, { error: 'Etapa inválida.' });
        try {
          await rest('rpc/fluxo_set_fulfillment', serviceRoleKey, {
            method: 'POST', body: JSON.stringify({ p_order_id: id, p_stage: stage }),
          });
        } catch (error) {
          const code = String(error?.databaseMessage || '');
          if (code.includes('order_not_found')) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
          if (code.includes('order_not_paid')) {
            return sendJson(res, 409, { error: 'Só pedido pago avança além de Recebido. Confira o pagamento antes de separar.' });
          }
          if (code.includes('invalid_fulfillment_stage')) return sendJson(res, 400, { error: 'Etapa inválida.' });
          throw error;
        }
        const rows = await rest(
          `orders?id=eq.${id}&select=${encodeURIComponent(ADMIN_SELECT)}&limit=1`,
          serviceRoleKey,
        );
        if (!rows?.length) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
        let notification;
        try {
          notification = await dispatchOrderNotifications(id);
        } catch (error) {
          console.error('[admin-orders] order notification dispatch failed', {
            status: error?.status || null,
            code: error?.code || null,
          });
          notification = { ok: false, error: 'notification_dispatch_failed', results: [] };
        }
        return sendJson(res, 200, { ...rows[0], notification });
      }
      let update;
      if (field === 'status') {
        const status = String(body.value || '').toUpperCase();
        if (!['NOVO', 'EM ATENDIMENTO'].includes(status)) return sendJson(res, 400, { error: 'Use a transação específica para concluir ou cancelar.' });
        update = { status };
      } else if (field === 'phone') {
        const phone = String(body.value || '').replace(/\D/g, '');
        if (phone.length < 10 || phone.length > 15) return sendJson(res, 400, { error: 'Telefone inválido.' });
        update = { phone };
      } else if (field === 'value') {
        const value = Number(body.value);
        if (!Number.isFinite(value) || value < 0 || value > 10000000) return sendJson(res, 400, { error: 'Valor inválido.' });
        update = { value: Math.round(value * 100) / 100 };
      } else return sendJson(res, 400, { error: 'Campo inválido.' });
      const rows = await rest(`orders?id=eq.${id}&select=${encodeURIComponent(ADMIN_SELECT)}`, serviceRoleKey, {
        method: 'PATCH', body: JSON.stringify(update), prefer: 'return=representation',
      });
      return rows?.length ? sendJson(res, 200, rows[0]) : sendJson(res, 404, { error: 'Pedido não encontrado.' });
    }

    return sendJson(res, 405, { error: 'Método não permitido.' });
  } catch (error) {
    console.error('[admin-orders] operation failed', error?.message || error);
    return sendJson(res, 400, { error: error?.message || 'Não foi possível concluir a operação.' });
  }
}
