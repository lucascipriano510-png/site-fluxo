// =====================================================================
// FLUXO OUTLET — Edge Function: mercado-pago
// Pagamento online via Mercado Pago Checkout Pro (página hospedada).
//
// Rotas (uma função só, verify_jwt = false no config.toml):
//   GET  /functions/v1/mercado-pago
//        -> health: { ok, configured } (nunca expõe segredo)
//   GET  /functions/v1/mercado-pago?installments=1
//        -> diagnóstico: 1x/2x de R$119,90 na conta + interest_free_2x
//   POST /functions/v1/mercado-pago  { action: "create_preference",
//                                      order_number, phone, method,
//                                      account_token }
//        TRAVA PRÉ-PAGAMENTO: exige token de conta válido, telefone
//        verificado (phone_verified_at) e telefone do pedido == conta;
//        carimba orders.account_id ANTES da reserva. Sem isso, 401/403
//        e nenhuma cobrança nasce. WhatsApp não passa por aqui.
//        method: "pix" (5% off sobre o valor do pedido) | "card"
//                (crédito em até 2x só em compra >= R$50; abaixo, 1x)
//        -> { ok, init_point, preference_id, amount, method,
//             reserved_until, order_number }
//   POST /functions/v1/mercado-pago  { action: "status",
//                                      order_number, phone, account_token }
//        -> recibo autenticado { ok, paid, paid_at, amount, method,
//             items, value, reserved_until, order_status,
//             fulfillment_status + timestamps do kanban }
// Pós-pagamento (2026-12-18): approved aplicado enfileira no banco
// (trigger) notificação loja+cliente e o kanban nasce 'recebido';
// esta função só avisa o endpoint interno assinado da Vercel
// (order-notification) pra despachar a fila — best-effort, nunca
// quebra webhook/baixa, e o dispatcher é idempotente (polling de
// status não spamma: só chama se houver linha queued).
//   POST /functions/v1/mercado-pago?webhook=1   (notification_url do MP)
//        Valida x-signature (se MP_WEBHOOK_SECRET existir), RECONSULTA o
//        pagamento em GET /v1/payments/:id, confere external_reference e
//        valor, e aplica via RPC fluxo_mp_apply_payment (idempotente).
//        Baixa de estoque só no approved, dentro da RPC.
//
// Regras de negócio:
//   * Reserva de ~30 min ao gerar a preferência; baixa só no approved.
//   * Retirada na loja (sem frete).
//   * Preço não vem do cliente: itens/valor do pedido são conferidos
//     contra a tabela products (valor do pedido <= soma dos itens, com
//     tolerância de cupom para baixo — ver MAX_COUPON_TOLERANCE).
//   * Sem MP_ACCESS_TOKEN: create_preference responde 503
//     payment_not_configured e o site segue vendendo pelo WhatsApp.
//
// Secrets (Supabase -> Edge Functions -> Secrets), nunca no código:
//   MP_ACCESS_TOKEN   token da aplicação MP (teste ou produção)
//   MP_WEBHOOK_SECRET segredo de assinatura dos webhooks (recomendado)
//   SITE_URL          ex.: https://www.fluxooutlet.com.br
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY são injetados pela plataforma.
// =====================================================================

// deno-lint-ignore-file no-explicit-any
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, apikey, x-client-info, x-signature, x-request-id',
};

const FN_NAME = 'mercado-pago';
const MP_API = 'https://api.mercadopago.com';
const RESERVATION_MINUTES = 30;
const PIX_DISCOUNT = 0.05; // 5% off só no Pix
// Cartão de crédito online até 2x. A preferência do Checkout Pro só
// define o TETO de parcelas (payment_methods.installments); quem define
// se o 2x é SEM JUROS é a conta do Mercado Pago (painel: Seu negócio >
// Custos > Configure os parcelamentos > Venda com parcelamento sem
// juros > Código QR e pagamentos on-line, ativar até 2x). Sem essa
// ativação o MP oferece o 2x com juros do comprador (medido 2026-12-18
// em conta de teste: R$119,90 em 2x de R$65,73, total R$131,46).
// Parcelas acima de 2x no online não são oferecidas de propósito:
// acima disso a loja fecha pelo WhatsApp/loja (até 4x sem juros lá).
// Regra esclarecida pela Vitoria em 2026-12-18: o mínimo de R$50 é da
// COMPRA pra parcelar, não por parcela. Compra abaixo de R$50 vai com
// teto de 1x na preferência; a partir de R$50, teto de 2x.
const MAX_INSTALLMENTS = 2;
const MIN_PURCHASE_FOR_INSTALLMENTS = 50;
// O pedido nasce no navegador (INSERT anon), então o valor gravado não é
// confiável sozinho: ele precisa caber na soma real dos itens. Para baixo,
// a tolerância cobre cupom (NOVOFLUXO5 = 5%; recompra pode chegar a 15%):
// abaixo de 80% da soma é tratado como adulteração/erro e não gera cobrança.
const MAX_COUPON_TOLERANCE = 0.2;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function digits(raw: unknown): string {
  return String(raw ?? '').replace(/\D/g, '');
}

// Telefone canônico BR: DDD + número (espelho de
// server/phoneVerification.js — mudou lá, muda aqui).
function phoneKey(raw: unknown): string {
  let d = digits(raw);
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length === 10 && /^[6789]/.test(d.slice(2))) d = `${d.slice(0, 2)}9${d.slice(2)}`;
  return d;
}
function phoneVariants(raw: unknown): string[] {
  const canon = phoneKey(raw);
  if (!canon) return [];
  const out = new Set([canon, `55${canon}`]);
  if (canon.length === 11 && canon[2] === '9') {
    const sem9 = canon.slice(0, 2) + canon.slice(3);
    out.add(sem9);
    out.add(`55${sem9}`);
  }
  return [...out];
}

// Token da conta (site-account): payload HMAC-SHA256 com chave derivada
// da service key. Espelho da validação de lá — sem token válido, sem
// pagamento online e sem recibo.
const b64urlDecode = (str: string) =>
  atob(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4));
async function phoneFromAccountToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!serviceKey) return null;
  const [payload, sigPart] = token.split('.');
  let sig: Uint8Array;
  try { sig = Uint8Array.from(b64urlDecode(sigPart), (c) => c.charCodeAt(0)); } catch { return null; }
  const material = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(serviceKey + '::site-account-v1'));
  const key = await crypto.subtle.importKey(
    'raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(payload));
  if (!ok) return null;
  try {
    const data = JSON.parse(b64urlDecode(payload));
    if (!data?.p || Date.now() > Number(data.exp)) return null;
    return phoneKey(String(data.p));
  } catch { return null; }
}

// Conta dona do token. phone_verified_at ausente (migration
// pré-pagamento não rodou) = verificationAvailable false -> trava
// fecha (503), nunca libera pagamento sem verificação.
async function findAccount(admin: any, phone: string) {
  const variants = phoneVariants(phone);
  const full = await admin.from('site_accounts')
    .select('id, name, phone, phone_verified_at').in('phone', variants).limit(1).maybeSingle();
  if (!full.error) return full.data ? { ...full.data, verificationAvailable: true } : null;
  const legacy = await admin.from('site_accounts')
    .select('id, name, phone').in('phone', variants).limit(1).maybeSingle();
  if (legacy.error || !legacy.data) return null;
  return { ...legacy.data, phone_verified_at: null, verificationAvailable: false };
}

// ISO 8601 com offset -03:00 (America/Sao_Paulo, sem horário de verão),
// formato que a API de preferências do MP espera nas expirações.
function mpDate(date: Date): string {
  const shifted = new Date(date.getTime() - 3 * 60 * 60 * 1000);
  return shifted.toISOString().replace(/\.\d{3}Z$/, '.000-03:00');
}

// Preço efetivo igual ao carrinho do site (src/App.jsx): oferta do dia
// vigente manda; senão o preço cheio. promotional_price é só vitrine em
// algumas telas e NÃO entra no total do carrinho, por isso fica fora.
function effectivePrice(product: any, now = Date.now()): number {
  const base = Number(product?.price) || 0;
  const pct = Math.round(Number(product?.offer_discount_percent));
  if (!product?.offer_active || !Number.isFinite(pct) || pct <= 0 || pct >= 100) return base;
  const raw = String(product?.offer_ends_at ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  let end: number;
  if (m) {
    // offer_ends_at é o último dia INCLUSIVO; morre à meia-noite seguinte
    // em America/Sao_Paulo (UTC-3).
    end = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1, 3, 0, 0, 0);
  } else {
    end = new Date(raw).getTime();
  }
  if (!Number.isFinite(end) || now >= end) return base;
  return round2(base * (1 - pct / 100));
}

function parseItems(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function adminClient() {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

// ---------------------------------------------------------------------
// Pós-pagamento: avisa o dispatcher de notificações na Vercel.
// Assinatura HMAC como a do verification-code (chave derivada da base
// compartilhada; espelho de server/orderNotifications.js — mudou lá,
// muda aqui). Corpo só { type, order_id }: texto/destinatário nunca
// saem daqui. Best-effort absoluto: qualquer falha é logada e engolida
// (a fila fica queued e o próximo webhook/status/admin despacha).
// ---------------------------------------------------------------------
async function orderNotificationSignature(orderId: number, timestamp: number) {
  const base = Deno.env.get('VERIFY_SEND_SECRET') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!base) return '';
  const material = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`${base}::order-notification-send-v1`));
  const key = await crypto.subtle.importKey(
    'raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign(
    'HMAC', key, new TextEncoder().encode(`${timestamp}.${orderId}`)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function notifyOrderNotifications(orderId: number) {
  try {
    const timestamp = Date.now();
    const signature = await orderNotificationSignature(orderId, timestamp);
    if (!signature) return;
    const siteUrl = (Deno.env.get('SITE_URL') || 'https://www.fluxooutlet.com.br')
      .replace(/\/+$/, '');
    const response = await fetch(`${siteUrl}/api/meta/whatsapp/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fluxo-order-timestamp': String(timestamp),
        'x-fluxo-order-signature': signature,
      },
      body: JSON.stringify({ type: 'order-notification', order_id: orderId }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      console.error('[mercado-pago] order-notification recusado', response.status);
    }
  } catch (err) {
    console.error('[mercado-pago] order-notification falhou', String(err));
  }
}

// Só chama o dispatcher se houver fila pendente pra este pedido:
// polling de status repetido vira no máximo uma consulta indexada,
// nunca spam de WhatsApp (o dispatcher também é idempotente).
async function notifyIfQueued(admin: any, orderId: number) {
  try {
    const { data, error } = await admin.from('order_notifications')
      .select('id')
      .eq('order_id', orderId)
      .eq('status', 'queued')
      .limit(1);
    if (error || !data?.length) return;
    await notifyOrderNotifications(orderId);
  } catch (err) {
    console.error('[mercado-pago] checagem da fila falhou', String(err));
  }
}

// Localiza o pedido por order_number + telefone. order_number NÃO é único
// (5 dígitos sorteados no checkout), por isso o telefone desempata e, em
// empate restante, vale o mais recente ainda pagável.
const FULFILLMENT_SELECT =
  'fulfillment_status, separated_at, ready_at, shipped_at, delivered_at, ' +
  'fulfillment_updated_at';

async function findOrder(admin: any, orderNumber: string, phone: string) {
  const baseSelect =
    'id, order_number, name, phone, items, value, status, payment_provider,' +
    'payment_method, payment_status, payment_preference_id, payment_init_point,' +
    'payment_id, payment_amount, payment_reserved_until, paid_at, created_at';
  // Degrada em escada se alguma migration ainda não rodou (kanban ->
  // conta -> base), em vez de quebrar pagamento/status.
  const attempts = [
    `${baseSelect}, account_id, checkout_request_id, ${FULFILLMENT_SELECT}`,
    `${baseSelect}, account_id, checkout_request_id`,
    baseSelect,
  ];
  let result: any = null;
  for (const select of attempts) {
    result = await admin.from('orders').select(select)
      .eq('order_number', orderNumber)
      .order('created_at', { ascending: false })
      .limit(20);
    if (!result.error) break;
  }
  const { data, error } = result;
  if (error) throw new Error(`orders_read_failed: ${error.message}`);
  const wanted = phoneKey(phone);
  const matches = (data || []).filter((o: any) => phoneKey(o.phone) === wanted);
  if (!matches.length) return null;
  const payable = matches.find(
    (o: any) => String(o.status || '').toUpperCase() === 'NOVO' && !o.paid_at,
  );
  return payable || matches[0];
}

// ---------------------------------------------------------------------
// create_preference
// ---------------------------------------------------------------------
async function createPreference(body: any) {
  const accessToken = Deno.env.get('MP_ACCESS_TOKEN') || '';
  if (!accessToken) return json({ error: 'payment_not_configured' }, 503);

  const orderNumber = String(body?.order_number ?? '').trim().slice(0, 40);
  const phone = digits(body?.phone);
  const method = String(body?.method ?? '').trim().toLowerCase();
  if (!orderNumber || phone.length < 10 || phone.length > 15) {
    return json({ error: 'invalid_request', message: 'order_number e phone são obrigatórios' }, 400);
  }
  if (method !== 'pix' && method !== 'card') {
    return json({ error: 'invalid_method', message: 'method deve ser pix ou card' }, 400);
  }

  const admin = adminClient();
  if (!admin) return json({ error: 'server_not_configured' }, 500);

  // Housekeeping oportunista: limpa reservas vencidas (a disponibilidade
  // já as ignora; isto mantém o estado legível para a loja).
  await admin.rpc('fluxo_mp_expire_reservations').then(
    () => undefined,
    () => undefined,
  );

  let order: any;
  try {
    order = await findOrder(admin, orderNumber, phone);
  } catch (err) {
    console.error('[mercado-pago] leitura do pedido falhou', String(err));
    return json({ error: 'order_read_failed' }, 500);
  }
  if (!order) return json({ error: 'order_not_found' }, 404);

  // --- Trava pré-pagamento (conta + telefone verificado) -----------
  // Pix/cartão só pra conta logada com posse do número provada no
  // WhatsApp e telefone do pedido igual ao da conta. Falha fechada:
  // sem migration/verificação, nenhuma cobrança nasce (WhatsApp segue).
  const tokenPhone = await phoneFromAccountToken(body?.account_token);
  if (!tokenPhone) {
    return json({ error: 'account_required', message: 'Entre na sua conta pra pagar online.' }, 401);
  }
  const account = await findAccount(admin, tokenPhone).catch(() => null);
  if (!account) return json({ error: 'account_not_found' }, 401);
  if (!account.verificationAvailable) {
    return json({ error: 'verification_not_configured', message: 'Pagamento online ainda não liberado.' }, 503);
  }
  if (phoneKey(account.phone) !== tokenPhone) {
    return json({ error: 'phone_mismatch', message: 'O telefone da conta não confere.' }, 403);
  }
  if (!account.phone_verified_at) {
    return json({ error: 'phone_not_verified', message: 'Confirme seu número no WhatsApp pra pagar online.' }, 403);
  }
  if (phoneKey(order.phone) !== phoneKey(account.phone) || phoneKey(phone) !== phoneKey(account.phone)) {
    return json({ error: 'phone_mismatch', message: 'O telefone do pedido é diferente do telefone da conta.' }, 403);
  }
  if (order.account_id && String(order.account_id) !== String(account.id)) {
    return json({ error: 'phone_mismatch', message: 'Este pedido pertence a outra conta.' }, 403);
  }
  // Carimba o dono ANTES da reserva: recibo/Meus Pedidos leem por
  // account_id e pedido pago nunca fica órfão de conta.
  if (!order.account_id) {
    const { error: stampError } = await admin.from('orders')
      .update({ account_id: account.id }).eq('id', order.id);
    if (stampError) {
      console.error('[mercado-pago] carimbo account_id falhou', stampError.message);
      return json({ error: 'verification_not_configured', message: 'Pagamento online ainda não liberado.' }, 503);
    }
    order.account_id = account.id;
  }

  if (order.paid_at || order.payment_status === 'approved') {
    return json({ error: 'already_paid', message: 'Pedido já pago' }, 409);
  }
  if (String(order.status || '').toUpperCase() !== 'NOVO') {
    return json({ error: 'order_not_payable', message: 'Pedido não está aberto para pagamento' }, 409);
  }

  const orderValue = round2(order.value);
  if (!(orderValue > 0)) return json({ error: 'invalid_order_value' }, 409);
  const amount = method === 'pix' ? round2(orderValue * (1 - PIX_DISCOUNT)) : orderValue;

  // Reuso: mesma tentativa ainda válida (reserva ativa, mesmo método e
  // valor, preferência viva) devolve o mesmo link em vez de criar outro
  // cobrável em paralelo.
  const reservedUntilMs = order.payment_reserved_until
    ? new Date(order.payment_reserved_until).getTime()
    : 0;
  if (
    order.payment_preference_id &&
    order.payment_init_point &&
    order.payment_method === method &&
    Math.abs(Number(order.payment_amount || 0) - amount) <= 0.01 &&
    ['pending', 'in_process'].includes(order.payment_status) &&
    // Não reusar link sandbox depois da troca para produção (nem o inverso).
    accessToken.startsWith('TEST-') === String(order.payment_init_point).includes('sandbox') &&
    reservedUntilMs > Date.now() + 5 * 60 * 1000
  ) {
    return json({
      ok: true,
      reused: true,
      init_point: order.payment_init_point,
      preference_id: order.payment_preference_id,
      amount,
      method,
      order_number: order.order_number,
      reserved_until: order.payment_reserved_until,
    });
  }

  // --- Validação contra products (nunca confiar no cliente) ----------
  const items = parseItems(order.items);
  if (!items.length || items.length > 100) {
    return json({ error: 'invalid_items', message: 'Pedido sem itens válidos' }, 409);
  }
  const parsedItems: { id: number; qty: number; size: string; price: number }[] = [];
  for (const item of items) {
    const id = Number(item?.id);
    const qty = Number(item?.qty ?? item?.quantity ?? 1);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty <= 0 || qty > 100) {
      return json({ error: 'invalid_items', message: 'Item inválido no pedido' }, 409);
    }
    parsedItems.push({
      id,
      qty,
      size: String(item?.size ?? 'U').slice(0, 40),
      price: Number(item?.price) || 0,
    });
  }

  const productIds = [...new Set(parsedItems.map((i) => i.id))];
  const { data: products, error: productsError } = await admin
    .from('products')
    .select('id, name, price, offer_active, offer_discount_percent, offer_ends_at, is_active')
    .in('id', productIds);
  if (productsError) {
    console.error('[mercado-pago] leitura de products falhou', productsError.message);
    return json({ error: 'products_read_failed' }, 500);
  }
  const byId = new Map<number, any>((products || []).map((p: any) => [Number(p.id), p]));

  let itemsSum = 0;
  const descriptionParts: string[] = [];
  for (const item of parsedItems) {
    const product = byId.get(item.id);
    if (!product) {
      return json(
        { error: 'product_not_found', message: 'Um item do pedido não existe mais no catálogo' },
        409,
      );
    }
    if (product.is_active === false) {
      return json(
        { error: 'product_unavailable', message: 'Um item do pedido saiu do catálogo' },
        409,
      );
    }
    const unit = effectivePrice(product);
    if (!(unit > 0)) {
      return json({ error: 'invalid_product_price' }, 409);
    }
    itemsSum = round2(itemsSum + unit * item.qty);
    descriptionParts.push(
      `${item.qty}x ${String(product.name || 'Produto').slice(0, 80)}${item.size ? ` (${item.size})` : ''}`,
    );
  }

  // Valor do pedido (já com cupom, sem Pix) tem que caber na soma real:
  // acima = preço caiu desde o pedido ou adulteração; muito abaixo =
  // cupom maior que qualquer cupom existente ou adulteração.
  if (orderValue > itemsSum + 0.01) {
    return json(
      {
        error: 'price_changed',
        message: 'O valor do pedido não confere com o catálogo atual. Refaça o pedido ou chame no WhatsApp.',
      },
      409,
    );
  }
  if (orderValue < round2(itemsSum * (1 - MAX_COUPON_TOLERANCE)) - 0.01) {
    return json(
      {
        error: 'value_below_catalog',
        message: 'O valor do pedido não confere com o catálogo atual. Refaça o pedido ou chame no WhatsApp.',
      },
      409,
    );
  }

  // --- Reserva (~30 min) antes de mandar o cliente pagar -------------
  const { data: reserved, error: reserveError } = await admin.rpc('fluxo_mp_reserve_order', {
    p_order_id: order.id,
    p_method: method,
    p_amount: amount,
    p_minutes: RESERVATION_MINUTES,
  });
  if (reserveError) {
    const msg = String(reserveError.message || '');
    console.error('[mercado-pago] reserva recusada', msg);
    if (msg.includes('insufficient_stock') || msg.includes('size_not_found')) {
      return json(
        { error: 'insufficient_stock', message: 'Uma peça do pedido acabou ou está reservada. Chame no WhatsApp.' },
        409,
      );
    }
    if (msg.includes('already_paid')) return json({ error: 'already_paid' }, 409);
    return json({ error: 'reserve_failed', message: 'Não foi possível reservar as peças' }, 409);
  }
  const reservedOrder = Array.isArray(reserved) ? reserved[0] : reserved;
  const reservedUntil = reservedOrder?.payment_reserved_until || null;

  // --- Preferência no Mercado Pago -----------------------------------
  const siteUrl = (Deno.env.get('SITE_URL') || 'https://www.fluxooutlet.com.br').replace(/\/+$/, '');
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + RESERVATION_MINUTES * 60 * 1000);

  // Tipos excluídos por método. "Dinheiro em conta" (saldo MP) não é
  // excluível pela API — pode aparecer nas duas opções.
  const excludedTypes =
    method === 'pix'
      ? ['credit_card', 'debit_card', 'ticket', 'prepaid_card']
      : ['bank_transfer', 'debit_card', 'ticket', 'prepaid_card'];
  const maxInstallments =
    amount >= MIN_PURCHASE_FOR_INSTALLMENTS ? MAX_INSTALLMENTS : 1;

  const phoneDigits = phoneKey(order.phone || phone);
  const preference: any = {
    items: [
      {
        id: `fluxo-${order.id}`,
        title: `Pedido #${order.order_number} — Fluxo Outlet (retirada na loja)`.slice(0, 256),
        description: descriptionParts.join(' · ').slice(0, 256),
        category_id: 'fashion',
        quantity: 1,
        currency_id: 'BRL',
        unit_price: amount,
      },
    ],
    external_reference: `fluxo-${order.id}`,
    statement_descriptor: 'FLUXO OUTLET',
    payment_methods: {
      excluded_payment_types: excludedTypes.map((id) => ({ id })),
      ...(method === 'card'
        ? { installments: maxInstallments, default_installments: 1 }
        : {}),
    },
    expires: true,
    expiration_date_from: mpDate(now),
    expiration_date_to: mpDate(expiresAt),
    date_of_expiration: mpDate(expiresAt),
    notification_url: `${supabaseUrl}/functions/v1/${FN_NAME}?webhook=1`,
    back_urls: {
      success: `${siteUrl}/?pagamento=sucesso&pedido=${encodeURIComponent(order.order_number)}`,
      failure: `${siteUrl}/?pagamento=falha&pedido=${encodeURIComponent(order.order_number)}`,
      pending: `${siteUrl}/?pagamento=pendente&pedido=${encodeURIComponent(order.order_number)}`,
    },
    auto_return: 'approved',
    metadata: {
      order_id: order.id,
      order_number: String(order.order_number),
      method,
      pickup: true,
    },
  };
  if (phoneDigits.length === 10 || phoneDigits.length === 11) {
    preference.payer = {
      name: String(order.name || '').slice(0, 100) || undefined,
      phone: { area_code: phoneDigits.slice(0, 2), number: phoneDigits.slice(2) },
    };
  }

  let mpResponse: Response;
  try {
    mpResponse = await fetch(`${MP_API}/checkout/preferences`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify(preference),
    });
  } catch (err) {
    console.error('[mercado-pago] falha de rede ao criar preferência', String(err));
    await admin.rpc('fluxo_mp_release_reservation', { p_order_id: order.id }).then(
      () => undefined,
      () => undefined,
    );
    return json({ error: 'mp_unreachable', message: 'Pagamento indisponível no momento' }, 502);
  }

  const mpBody: any = await mpResponse.json().catch(() => ({}));
  // Credencial de teste (TEST-...) usa sandbox_init_point; produção usa
  // init_point. Misturar os dois gera checkout que não paga.
  const initPoint = accessToken.startsWith('TEST-')
    ? mpBody?.sandbox_init_point || mpBody?.init_point
    : mpBody?.init_point;
  if (!mpResponse.ok || !mpBody?.id || !initPoint) {
    // Nunca logar o token; o corpo de erro do MP não o contém.
    console.error(
      '[mercado-pago] MP recusou a preferência',
      mpResponse.status,
      JSON.stringify(mpBody).slice(0, 500),
    );
    await admin.rpc('fluxo_mp_release_reservation', { p_order_id: order.id }).then(
      () => undefined,
      () => undefined,
    );
    return json({ error: 'mp_preference_failed', message: 'Não foi possível gerar o pagamento' }, 502);
  }

  const { error: attachError } = await admin.rpc('fluxo_mp_attach_preference', {
    p_order_id: order.id,
    p_preference_id: String(mpBody.id),
    p_init_point: String(initPoint),
    p_amount: amount,
  });
  if (attachError) {
    // A preferência existe no MP e o webhook casa por external_reference,
    // então o pagamento ainda é aplicável; só perdemos o reuso do link.
    console.error('[mercado-pago] falha ao anexar preferência', attachError.message);
  }

  return json({
    ok: true,
    init_point: String(initPoint),
    preference_id: String(mpBody.id),
    amount,
    method,
    order_number: order.order_number,
    reserved_until: reservedUntil,
  });
}

// Reconciliação ativa: se o webhook atrasar/for recusado por segredo
// divergente, a consulta de status do dono do pedido reconsulta o
// Mercado Pago por external_reference e aplica o estado AUTORITATIVO da
// API (nunca o corpo de uma notificação). A RPC continua conferindo
// pedido, valor e idempotência; divergência não aplica nada.
async function reconcileOrderPayment(admin: any, order: any) {
  const accessToken = Deno.env.get('MP_ACCESS_TOKEN') || '';
  if (!accessToken || !order?.id || order.paid_at) return order;
  if (!['pending', 'in_process'].includes(String(order.payment_status || ''))) return order;
  if (!order.payment_preference_id) return order;
  try {
    const query = new URLSearchParams({
      external_reference: `fluxo-${order.id}`,
      sort: 'date_created',
      criteria: 'desc',
    });
    const response = await fetch(`${MP_API}/v1/payments/search?${query}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      console.error('[mercado-pago] reconciliação recusada', response.status);
      return order;
    }
    const body: any = await response.json().catch(() => null);
    const results = Array.isArray(body?.results) ? body.results : [];
    const expectedAmount = Number(order.payment_amount || 0);
    const candidates = results.filter((payment: any) =>
      String(payment?.external_reference || '') === `fluxo-${order.id}` &&
      Math.abs(Number(payment?.transaction_amount || 0) - expectedAmount) <= 0.01
    );
    const payment =
      candidates.find((p: any) => String(p?.status || '').toLowerCase() === 'approved') ||
      candidates[0];
    if (!payment?.id) return order;
    const status = String(payment.status || '').toLowerCase();
    const method =
      payment.payment_method_id === 'pix' || payment.payment_type_id === 'bank_transfer'
        ? 'pix'
        : payment.payment_type_id === 'credit_card'
          ? 'card'
          : order.payment_method;
    const { data: applied, error } = await admin.rpc('fluxo_mp_apply_payment', {
      p_order_id: order.id,
      p_mp_payment_id: String(payment.id),
      p_status: status,
      p_amount: round2(payment.transaction_amount),
      p_method: method,
      p_payload: {
        status_detail: payment.status_detail ?? null,
        payment_method_id: payment.payment_method_id ?? null,
        payment_type_id: payment.payment_type_id ?? null,
        installments: payment.installments ?? null,
        date_approved: payment.date_approved ?? null,
        external_reference: payment.external_reference ?? null,
        reconciled_via_status: true,
      },
    });
    if (error) {
      console.error('[mercado-pago] reconciliação não aplicada', error.message);
      return order;
    }
    // Approved recém-aplicado: trigger já enfileirou loja+cliente e
    // nasceu o kanban; despacha agora (best-effort, idempotente).
    if (status === 'approved' && applied?.applied && !applied?.duplicate) {
      await notifyIfQueued(admin, order.id);
    }
    const freshSelect =
      'id, order_number, name, phone, items, value, status, payment_provider,' +
      'payment_method, payment_status, payment_preference_id, payment_init_point,' +
      'payment_id, payment_amount, payment_reserved_until, paid_at, created_at, account_id';
    let freshResult = await admin.from('orders')
      .select(`${freshSelect}, ${FULFILLMENT_SELECT}`)
      .eq('id', order.id)
      .maybeSingle();
    if (freshResult.error) {
      freshResult = await admin.from('orders')
        .select(freshSelect)
        .eq('id', order.id)
        .maybeSingle();
    }
    return freshResult.data || order;
  } catch (err) {
    console.error('[mercado-pago] reconciliação falhou', String(err));
    return order;
  }
}

// ---------------------------------------------------------------------
// status (consulta do front após voltar do Checkout Pro)
// ---------------------------------------------------------------------
async function paymentStatus(body: any) {
  const orderNumber = String(body?.order_number ?? '').trim().slice(0, 40);
  const phone = digits(body?.phone);
  if (!orderNumber) return json({ error: 'invalid_request' }, 400);
  // Recibo é autenticado: só o dono da conta lê o próprio pagamento.
  const tokenPhone = await phoneFromAccountToken(body?.account_token);
  if (!tokenPhone) return json({ error: 'account_required' }, 401);
  const admin = adminClient();
  if (!admin) return json({ error: 'server_not_configured' }, 500);
  const account = await findAccount(admin, tokenPhone).catch(() => null);
  if (!account) return json({ error: 'account_not_found' }, 401);
  let order = await findOrder(admin, orderNumber, phone || tokenPhone).catch(() => null);
  if (!order) return json({ error: 'order_not_found' }, 404);
  const ownsOrder =
    (order.account_id && String(order.account_id) === String(account.id)) ||
    phoneKey(order.phone) === phoneKey(account.phone);
  if (!ownsOrder) return json({ error: 'order_not_found' }, 404);
  order = await reconcileOrderPayment(admin, order);
  // Pago com fila pendente (ex.: webhook aplicou mas o aviso falhou):
  // o polling do dono despacha. Sem fila, é só uma consulta indexada.
  if (order.paid_at) await notifyIfQueued(admin, order.id);
  return json({
    ok: true,
    order_number: order.order_number,
    order_status: order.status,
    payment_status: order.payment_status,
    payment_method: order.payment_method,
    amount: order.payment_amount != null ? Number(order.payment_amount) : null,
    value: order.value != null ? Number(order.value) : null,
    items: parseItems(order.items),
    paid: !!order.paid_at,
    paid_at: order.paid_at,
    reserved_until: order.payment_reserved_until,
    fulfillment_status: order.fulfillment_status ?? null,
    separated_at: order.separated_at ?? null,
    ready_at: order.ready_at ?? null,
    shipped_at: order.shipped_at ?? null,
    delivered_at: order.delivered_at ?? null,
    fulfillment_updated_at: order.fulfillment_updated_at ?? null,
  });
}

// ---------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------
async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Manifest oficial do MP: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
// (par ausente sai do manifest; data.id alfanumérico vai em minúsculas).
async function validSignature(req: Request, dataId: string): Promise<boolean> {
  const secret = Deno.env.get('MP_WEBHOOK_SECRET') || '';
  if (!secret) return true; // sem segredo configurado, vale a reconsulta
  const header = req.headers.get('x-signature') || '';
  const parts = new Map(
    header.split(',').map((part) => {
      const idx = part.indexOf('=');
      return idx > 0
        ? [part.slice(0, idx).trim(), part.slice(idx + 1).trim()] as [string, string]
        : [part.trim(), ''] as [string, string];
    }),
  );
  const ts = parts.get('ts') || '';
  const v1 = parts.get('v1') || '';
  if (!ts || !v1) return false;
  const requestId = req.headers.get('x-request-id') || '';
  let manifest = '';
  if (dataId) manifest += `id:${dataId.toLowerCase()};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${ts};`;
  const expected = await hmacSha256Hex(secret, manifest);
  return timingSafeEqual(expected, v1.toLowerCase());
}

async function recordEvent(admin: any, event: Record<string, unknown>) {
  const { error } = await admin.from('payment_events').insert(event);
  if (error && !String(error.message || '').includes('duplicate')) {
    console.error('[mercado-pago] falha ao gravar payment_event', error.message);
  }
}

async function handleWebhook(req: Request, url: URL, body: any) {
  const accessToken = Deno.env.get('MP_ACCESS_TOKEN') || '';
  if (!accessToken) return json({ error: 'payment_not_configured' }, 503);

  const type = String(url.searchParams.get('type') || body?.type || body?.topic || '').toLowerCase();
  const dataId = String(
    url.searchParams.get('data.id') || body?.data?.id || url.searchParams.get('id') || '',
  ).trim();

  // Só pagamento interessa; merchant_order etc. são confirmados e ignorados.
  if (type && type !== 'payment') return json({ ok: true, ignored: type });
  if (!dataId) return json({ ok: true, ignored: 'missing_payment_id' });

  // Assinatura inválida NÃO encerra mais o fluxo: a notificação legada da
  // preference (notification_url/IPN) pode vir sem assinatura do painel, e
  // segredo de outro modo recusava pagamento real já recebido. A trava que
  // decide é a reconsulta autenticada abaixo + external_reference + valor
  // conferidos na RPC. Quem forja uma chamada só consegue fazer a função
  // ler o estado verdadeiro daquele pagamento na conta da loja.
  const signatureValid = await validSignature(req, dataId);
  if (!signatureValid) {
    console.error('[mercado-pago] webhook sem assinatura válida; reconciliando pela API');
  }

  const admin = adminClient();
  if (!admin) return json({ error: 'server_not_configured' }, 500);

  // Reconsulta: o corpo do webhook nunca é fonte da verdade.
  let paymentResponse: Response;
  try {
    paymentResponse = await fetch(`${MP_API}/v1/payments/${encodeURIComponent(dataId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    console.error('[mercado-pago] falha de rede na reconsulta', String(err));
    return json({ error: 'mp_unreachable' }, 502); // MP tenta de novo
  }
  if (paymentResponse.status === 404) {
    return json({ ok: true, ignored: 'payment_not_found' });
  }
  if (!paymentResponse.ok) {
    console.error('[mercado-pago] reconsulta recusada', paymentResponse.status);
    return json({ error: 'mp_lookup_failed' }, 502);
  }
  const payment: any = await paymentResponse.json().catch(() => null);
  if (!payment?.id) return json({ error: 'mp_lookup_failed' }, 502);

  const externalReference = String(payment.external_reference || '');
  const match = /^fluxo-(\d+)$/.exec(externalReference);
  const status = String(payment.status || '').toLowerCase();
  const amount = payment.transaction_amount != null ? round2(payment.transaction_amount) : null;
  const method =
    payment.payment_method_id === 'pix' || payment.payment_type_id === 'bank_transfer'
      ? 'pix'
      : payment.payment_type_id === 'credit_card'
        ? 'card'
        : null;
  // Resumo enxuto para auditoria (sem e-mail/documento do pagador).
  const payloadSummary = {
    status_detail: payment.status_detail ?? null,
    payment_method_id: payment.payment_method_id ?? null,
    payment_type_id: payment.payment_type_id ?? null,
    installments: payment.installments ?? null,
    date_approved: payment.date_approved ?? null,
    external_reference: externalReference || null,
    signature_valid: signatureValid,
  };

  if (!match) {
    await recordEvent(admin, {
      order_id: null,
      event_type: 'webhook_unmatched',
      mp_payment_id: String(payment.id),
      status,
      amount,
      dedupe_key: `mp:${payment.id}:${status}:unmatched`,
      payload: payloadSummary,
    });
    return json({ ok: true, ignored: 'unmatched_external_reference' });
  }
  const orderId = Number(match[1]);

  const { data: applied, error: applyError } = await admin.rpc('fluxo_mp_apply_payment', {
    p_order_id: orderId,
    p_mp_payment_id: String(payment.id),
    p_status: status,
    p_amount: amount,
    p_method: method,
    p_payload: payloadSummary,
  });
  if (applyError) {
    const msg = String(applyError.message || '');
    // Divergências definitivas não adianta o MP repetir: registra e
    // confirma o recebimento. O resto é transitório -> 500 p/ retry.
    if (
      msg.includes('amount_mismatch') ||
      msg.includes('payment_already_used') ||
      msg.includes('order_not_found') ||
      msg.includes('invalid_status')
    ) {
      console.error('[mercado-pago] webhook não aplicado', msg);
      await recordEvent(admin, {
        order_id: msg.includes('order_not_found') ? null : orderId,
        event_type: msg.includes('amount_mismatch') ? 'amount_mismatch' : 'webhook_rejected',
        mp_payment_id: String(payment.id),
        status,
        amount,
        dedupe_key: `mp:${payment.id}:${status}:rejected`,
        payload: { ...payloadSummary, error: msg.slice(0, 300) },
      });
      return json({ ok: true, applied: false, reason: msg.split(':')[0] });
    }
    console.error('[mercado-pago] falha ao aplicar pagamento', msg);
    return json({ error: 'apply_failed' }, 500);
  }

  if (applied?.needs_attention) {
    console.error(
      '[mercado-pago] pagamento precisa de atenção manual',
      JSON.stringify(applied).slice(0, 500),
    );
  }
  // Approved aplicado (não-duplicado): trigger enfileirou loja+cliente
  // e o kanban nasceu 'recebido' — despacha a fila agora. Duplicado
  // também passa pela checagem: se o aviso anterior falhou, a fila
  // continua queued e este retry do MP resolve. Best-effort: falha
  // aqui nunca muda a resposta do webhook nem desfaz a baixa.
  if (status === 'approved') {
    await notifyIfQueued(admin, orderId);
  }
  return json({ ok: true, ...applied });
}

// ---------------------------------------------------------------------
// Diagnóstico de parcelas (GET ?installments=1): consulta a tabela de
// parcelas da CONTA (token dos secrets) para um valor fixo de referência
// e devolve só 1x/2x + se o 2x está sem juros. É a prova de que a
// ativação "parcelas sem juros até 2x" do painel do MP está valendo em
// produção — a preferência sozinha não garante isso. Valor/bandeira
// fixos (sem entrada do chamador), cache de 10 min por isolate e
// nenhum segredo/PII na resposta: taxa de parcela é o que qualquer
// comprador vê no checkout.
let installmentsCache: { at: number; body: any } | null = null;
async function installmentsDiagnostic() {
  const accessToken = Deno.env.get('MP_ACCESS_TOKEN') || '';
  if (!accessToken) return json({ error: 'payment_not_configured' }, 503);
  if (installmentsCache && Date.now() - installmentsCache.at < 10 * 60 * 1000) {
    return json(installmentsCache.body);
  }
  const amount = 119.9;
  try {
    const query = new URLSearchParams({
      amount: String(amount),
      payment_method_id: 'visa',
    });
    const response = await fetch(
      `${MP_API}/v1/payment_methods/installments?${query}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!response.ok) {
      console.error('[mercado-pago] diagnóstico de parcelas recusado', response.status);
      return json({ error: 'mp_installments_failed' }, 502);
    }
    const data: any = await response.json().catch(() => null);
    const costs = Array.isArray(data?.[0]?.payer_costs) ? data[0].payer_costs : [];
    const options = costs
      .filter((c: any) => Number(c?.installments) <= MAX_INSTALLMENTS)
      .map((c: any) => ({
        installments: Number(c.installments),
        installment_amount: round2(c.installment_amount),
        total_amount: round2(c.total_amount),
        installment_rate: Number(c.installment_rate || 0),
      }));
    const two = options.find((o: any) => o.installments === MAX_INSTALLMENTS);
    const body = {
      ok: true,
      reference_amount: amount,
      max_installments: MAX_INSTALLMENTS,
      options,
      interest_free_2x: !!two && two.installment_rate === 0 &&
        Math.abs(two.total_amount - amount) <= 0.01,
    };
    installmentsCache = { at: Date.now(), body };
    return json(body);
  } catch (err) {
    console.error('[mercado-pago] diagnóstico de parcelas falhou', String(err));
    return json({ error: 'mp_unreachable' }, 502);
  }
}

// ---------------------------------------------------------------------
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  const url = new URL(req.url);

  if (req.method === 'GET') {
    if (url.searchParams.get('installments') === '1') {
      return await installmentsDiagnostic();
    }
    // Health: só diz se está configurado, nunca expõe segredo.
    return json({
      ok: true,
      fn: FN_NAME,
      configured: !!(Deno.env.get('MP_ACCESS_TOKEN') || ''),
    });
  }
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const body: any = await req.json().catch(() => ({}));
  const isWebhook =
    url.searchParams.get('webhook') === '1' ||
    url.pathname.endsWith('/webhook') ||
    body?.type === 'payment' ||
    String(body?.action || '').startsWith('payment.') ||
    req.headers.has('x-signature');

  try {
    if (isWebhook) return await handleWebhook(req, url, body);
    const action = String(body?.action || 'create_preference');
    if (action === 'create_preference') return await createPreference(body);
    if (action === 'status') return await paymentStatus(body);
    return json({ error: 'unknown_action' }, 400);
  } catch (err) {
    console.error('[mercado-pago] erro inesperado', String(err));
    return json({ error: 'internal_error' }, 500);
  }
});
