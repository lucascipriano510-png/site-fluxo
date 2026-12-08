// =====================================================================
// FLUXO OUTLET — Edge Function: meta-messaging-signals
// Devolve para a Meta o desfecho das conversas de WhatsApp.
//
// A Meta so ve o primeiro toque (o clique no anuncio e a 1a mensagem).
// Quem responde, pergunta preco/tamanho e some, e quem compra, ela nunca
// fica sabendo. Esta funcao le as conversas guardadas pelo webhook do
// WhatsApp (whatsapp_crm_contacts / whatsapp_crm_messages), classifica
// cada contato e envia o sinal positivo de volta pela webhook-meta (CAPI):
//
//   COMPROU     -> Purchase (com o valor do pedido)
//   INTERESSADO -> Lead (respondeu depois da loja, ou perguntou preco/
//                  tamanho/pagamento/entrega)
//   CURIOSO     -> nada. O silencio e o filtro: a Meta aprende a buscar
//                  quem se parece com quem comprou / demonstrou interesse.
//
// DEDUP: um sinal por (contato, tipo) — event_id deterministico e tabela
// meta_messaging_signals. Rodar de novo nao reenvia nada.
//
// Chamada:
//   GET  /functions/v1/meta-messaging-signals?dry_run=1   (so classifica)
//   POST /functions/v1/meta-messaging-signals             (classifica e envia)
// Auth: header x-webhook-secret com o mesmo segredo da webhook-meta.
// =====================================================================

// deno-lint-ignore-file no-explicit-any
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-webhook-secret, apikey, x-client-info',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const FN_VERSION = '2026-12-08.2';
const FN_NAME = 'meta-messaging-signals';
const WINDOW_DAYS = 7; // conversas dos ultimos 7 dias
const ORDER_WINDOW_DAYS = 30; // pedidos dos ultimos 30 dias

const INTEREST_WORDS = [
  'preco', 'valor', 'tamanho', 'pix', 'entrega', 'frete', 'disponivel',
  'quero', 'vou querer', 'fecha', 'fechou', 'comprar', 'compra',
  'parcela', 'cartao', 'boleto', 'manda foto', 'tem ',
];

function normPhone(raw: string): string {
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('55') && d.length >= 12) return d;
  if (d.length === 10 || d.length === 11) return '55' + d;
  return d;
}

function normText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function looksInterested(text: string): boolean {
  const t = normText(text);
  return INTEREST_WORDS.some((w) => t.includes(w));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  const url = new URL(req.url);
  const dryRun = url.searchParams.get('dry_run') === '1' ||
    (req.method === 'POST' && (await req.clone().json().catch(() => ({})))?.dry_run === true);

  if (req.method === 'GET' && !dryRun) {
    return json({ ok: true, fn: FN_NAME, version: FN_VERSION, window_days: WINDOW_DAYS });
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const WEBHOOK_SECRET = Deno.env.get('META_WEBHOOK_SECRET')!;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return json({ error: 'Missing server env vars' }, 500);

  // Auth: mesmo segredo compartilhado da webhook-meta.
  const headerSecret = req.headers.get('x-webhook-secret') || '';
  if (WEBHOOK_SECRET && headerSecret !== WEBHOOK_SECRET) {
    return json({ error: 'Unauthorized' }, 401);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const orderSince = new Date(Date.now() - ORDER_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

  // 1) Mensagens recentes, agrupadas por contato.
  const { data: messages, error: msgErr } = await admin
    .from('whatsapp_crm_messages')
    .select('contact_id, direction, message_type, content, message_at')
    .gte('message_at', since)
    .order('message_at', { ascending: true })
    .limit(5000);
  if (msgErr) return json({ error: 'Failed to read messages', details: msgErr.message }, 500);

  const byContact = new Map<string, any[]>();
  for (const m of messages || []) {
    if (!m.contact_id) continue;
    if (!byContact.has(m.contact_id)) byContact.set(m.contact_id, []);
    byContact.get(m.contact_id)!.push(m);
  }
  if (byContact.size === 0) {
    return json({ ok: true, dry_run: dryRun, scanned: 0, classified: { compradores: 0, interessados: 0, curiosos: 0 }, signals: [] });
  }

  const contactIds = [...byContact.keys()];
  const { data: contacts, error: ctErr } = await admin
    .from('whatsapp_crm_contacts')
    .select('id, phone_digits, display_name')
    .in('id', contactIds);
  if (ctErr) return json({ error: 'Failed to read contacts', details: ctErr.message }, 500);
  const contactById = new Map((contacts || []).map((c: any) => [c.id, c]));

  // 2) Pedidos concluidos recentes, por telefone normalizado.
  const { data: orders, error: ordErr } = await admin
    .from('orders')
    .select('id, phone, value, status, created_at')
    .gte('created_at', orderSince)
    .eq('status', 'CONCLUÍDO')
    .limit(2000);
  if (ordErr) return json({ error: 'Failed to read orders', details: ordErr.message }, 500);
  const orderByPhone = new Map<string, any>();
  for (const o of orders || []) {
    const ph = normPhone(o.phone);
    if (ph && !orderByPhone.has(ph)) orderByPhone.set(ph, o);
  }

  // 3) Sinais ja enviados (dedup). So conta o que chegou na Meta — erro
  // nao bloqueia uma nova tentativa na proxima rodada.
  const { data: sent } = await admin
    .from('meta_messaging_signals')
    .select('contact_id, signal, event_id')
    .eq('status', 'enviado')
    .in('contact_id', contactIds);
  const sentKeys = new Set((sent || []).map((s: any) => `${s.contact_id}:${s.signal}`));

  // 4) Classifica cada contato.
  const classified = { compradores: 0, interessados: 0, curiosos: 0 };
  const signals: any[] = [];
  for (const [contactId, msgs] of byContact) {
    const contact = contactById.get(contactId);
    if (!contact?.phone_digits) continue;
    const phone = normPhone(contact.phone_digits);
    const inbound = msgs.filter((m: any) => m.direction === 'inbound');
    if (inbound.length === 0) continue;

    const order = orderByPhone.get(phone);
    let signal: 'comprador' | 'interessado' | 'curioso' = 'curioso';
    let eventName = '';
    let eventId = '';
    let value = 0;
    let orderId: string | null = null;

    if (order) {
      signal = 'comprador';
      eventName = 'Purchase';
      eventId = `wa-purchase-${order.id}`;
      value = Number(order.value || 0);
      orderId = String(order.id);
    } else {
      // Interessado: respondeu depois que a loja respondeu, ou perguntou
      // preco / tamanho / pagamento / entrega.
      const firstOutboundAt = msgs.find((m: any) => m.direction === 'outbound')?.message_at;
      const repliedAfterStore = firstOutboundAt
        ? inbound.some((m: any) => m.message_at > firstOutboundAt)
        : false;
      const askedInterest = inbound.some((m: any) => looksInterested(m.content));
      if (repliedAfterStore || askedInterest) {
        signal = 'interessado';
        eventName = 'Lead';
        eventId = `wa-lead-${contactId}`;
      }
    }

    classified[signal === 'comprador' ? 'compradores' : signal === 'interessado' ? 'interessados' : 'curiosos']++;
    if (signal === 'curioso') continue;
    if (sentKeys.has(`${contactId}:${signal}`)) continue; // ja enviado antes

    signals.push({
      contact_id: contactId, phone_digits: phone, signal,
      event_name: eventName, event_id: eventId, order_id: orderId, value,
      display_name: contact.display_name || null,
    });
  }

  // 5) Dry-run: so mostra, nao envia nem grava.
  if (dryRun) {
    return json({ ok: true, dry_run: true, scanned: byContact.size, classified, signals });
  }

  // 6) Envia cada sinal pela webhook-meta (CAPI) e grava o recibo.
  // Envio espacado + 1 retry em rate limit: 32 envios em rajada batiam
  // no limite da Meta. Upsert por event_id para a 2a tentativa nao
  // quebrar na chave unica.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function sendSignal(s: any): Promise<{ status: string; received: number; error: string | null }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(`${SUPABASE_URL}/functions/v1/webhook-meta`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-webhook-secret': WEBHOOK_SECRET },
          body: JSON.stringify({
            event_name: s.event_name, event_id: s.event_id,
            phone: s.phone_digits, value: s.value, currency: 'BRL',
          }),
        });
        const body = await r.json().catch(() => ({}));
        if (r.ok && body?.ok) return { status: 'enviado', received: Number(body.events_received || 0), error: null };
        const errText = JSON.stringify(body).slice(0, 500);
        if (/rate limit/i.test(errText) && attempt === 0) { await sleep(20000); continue; }
        return { status: 'erro', received: 0, error: errText };
      } catch (e) {
        return { status: 'erro', received: 0, error: String((e as Error)?.message || e).slice(0, 500) };
      }
    }
    return { status: 'erro', received: 0, error: 'tentativas esgotadas' };
  }

  const results: any[] = [];
  for (const s of signals) {
    const { status, received, error } = await sendSignal(s);
    await sleep(800);

    const { error: insErr } = await admin.from('meta_messaging_signals').upsert({
      contact_id: s.contact_id, phone_digits: s.phone_digits, signal: s.signal,
      event_name: s.event_name, event_id: s.event_id, order_id: s.order_id,
      value: s.value, status, meta_events_received: received, error,
      sent_at: status === 'enviado' ? new Date().toISOString() : null,
    }, { onConflict: 'event_id' });
    const finalError = insErr ? `${error || ''} [recibo falhou: ${insErr.message}]`.trim() : error;
    results.push({ ...s, status, meta_events_received: received, error: finalError });
  }

  return json({ ok: true, dry_run: false, scanned: byContact.size, classified, sent: results.length, signals: results });
});
