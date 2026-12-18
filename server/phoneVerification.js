// =====================================================================
// FLUXO OUTLET — Confirmação de número pelo WhatsApp (2026-12-18,
// correção da Vitoria: quem envia o código é a LOJA)
//
// A loja envia um código numérico de 6 dígitos pro WhatsApp do cliente
// e ele DIGITA o código no site. Nunca o contrário: cliente não manda
// código pra loja, webhook não intercepta nada.
//
// Arquitetura (sem api/ novo, sem segredo novo):
//   site -> Edge Function site-account (emite o código, guarda só o
//           HMAC no banco, NUNCA devolve o código ao navegador)
//        -> POST assinado (HMAC derivado da SUPABASE_SERVICE_ROLE_KEY,
//           que os dois lados já têm) pro endpoint EXISTENTE
//           api/meta/whatsapp/send.js, modo type=verification-code
//        -> send.js confere a janela de 24h no CRM e, só dentro dela,
//           envia texto livre via WhatsApp Cloud API oficial
//           (server/whatsappCloudApi.js, conexão criptografada com
//           META_TOKEN_ENCRYPTION_KEY da Vercel).
//   Fora da janela: NÃO envia texto livre (regra da Meta) — responde
//   window_closed/template_required e a UI oferece fechar pelo
//   WhatsApp (a mensagem do cliente abre a janela) ou o código de
//   recuperação. Template de autenticação aprovado resolveria fora da
//   janela, mas submeter template exige o sim da Vitoria — nada foi
//   submetido e nenhum template é inventado aqui.
//
// Este módulo é a fonte da verdade da lógica pura (Node/Vercel).
// A Edge Function (Deno, arquivo único) espelha canonicalPhoneBR,
// hash, assinatura e decisões — mudou aqui, muda lá:
//   supabase/functions/site-account/index.ts
// =====================================================================
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// ---------------------------------------------------------------------
// Telefone canônico BR: DDD + número (11 dígitos com o 9, 10 no fixo).
// Aceita com/sem 55, com/sem o 9º dígito (a Meta tira o 9 do wa_id).
// É A forma de comparar/gravar telefone em conta, pedido e CRM.
// ---------------------------------------------------------------------
export function canonicalPhoneBR(value) {
  let d = String(value ?? '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  // DDD + 8 dígitos começando 6-9 = celular sem o 9 (formato da Meta).
  if (d.length === 10 && /^[6789]/.test(d.slice(2))) d = `${d.slice(0, 2)}9${d.slice(2)}`;
  return d;
}

export function isValidPhoneBR(value) {
  const d = canonicalPhoneBR(value);
  return d.length === 10 || d.length === 11;
}

// Variantes legadas do mesmo número (conta/pedido antigos podem ter 55
// ou estar sem o 9). Leitura casa qualquer uma; escrita nova é canônica.
export function phoneVariantsBR(value) {
  const canon = canonicalPhoneBR(value);
  if (!canon) return [];
  const out = new Set([canon, `55${canon}`]);
  if (canon.length === 11 && canon[2] === '9') {
    const sem9 = canon.slice(0, 2) + canon.slice(3);
    out.add(sem9);
    out.add(`55${sem9}`);
  }
  return [...out];
}

export function phonesMatchBR(a, b) {
  const ca = canonicalPhoneBR(a);
  return !!ca && ca === canonicalPhoneBR(b);
}

// ---------------------------------------------------------------------
// Código: 6 dígitos numéricos, uso único, 10 min. No banco vai só o
// HMAC ligado à conta e ao propósito, com chave derivada da service
// key — vazar a tabela não revela código nenhum (6 dígitos em sha256
// puro seriam força-brutáveis offline em segundos).
// ---------------------------------------------------------------------
export const VERIFY_TTL_MINUTES = 10;
export const VERIFY_MAX_ATTEMPTS = 5;
export const VERIFY_COOLDOWN_SECONDS = 60;
export const VERIFY_MAX_PER_HOUR = 5;
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

export function normalizeVerificationCode(value) {
  const d = String(value ?? '').replace(/\D/g, '');
  return d.length === 6 ? d : null;
}

const derivedKey = (serviceRoleKey, label) =>
  createHash('sha256').update(`${serviceRoleKey}::${label}`).digest();

export function verificationCodeHash(code, accountId, purpose, serviceRoleKey) {
  return createHmac('sha256', derivedKey(serviceRoleKey, 'site-account-verify-code-v1'))
    .update(`${code}:${accountId}:${purpose}`)
    .digest('hex');
}

function safeEqHex(a, b) {
  const ba = Buffer.from(String(a || ''), 'hex');
  const bb = Buffer.from(String(b || ''), 'hex');
  return ba.length > 0 && ba.length === bb.length && timingSafeEqual(ba, bb);
}

// ---------------------------------------------------------------------
// Emissão: cooldown de 60s entre códigos ENVIADOS (o cliente já tem um
// código vivo no WhatsApp — reenviar antes só confunde) e teto de 5
// emissões/hora por conta+propósito contando TODAS as tentativas
// (inclusive janela fechada/falha de envio: é a trava anti-abuso do
// recover_whatsapp_start, que não exige login).
// rows = emissões da última hora, mais recente primeiro,
//        { created_at, sent_at }.
// ---------------------------------------------------------------------
export function decideCodeEmission({ rows, now = Date.now() }) {
  const lista = Array.isArray(rows) ? rows : [];
  if (lista.length >= VERIFY_MAX_PER_HOUR) {
    const maisAntiga = new Date(lista[lista.length - 1].created_at).getTime();
    const retry = Math.max(1, Math.ceil((maisAntiga + 3600_000 - now) / 1000));
    return { ok: false, reason: 'rate_limited', retry_after_seconds: retry };
  }
  const ultimoEnviado = lista.find((r) => r.sent_at);
  if (ultimoEnviado) {
    const desde = now - new Date(ultimoEnviado.sent_at).getTime();
    if (desde < VERIFY_COOLDOWN_SECONDS * 1000) {
      return {
        ok: false,
        reason: 'cooldown',
        retry_after_seconds: Math.ceil((VERIFY_COOLDOWN_SECONDS * 1000 - desde) / 1000),
      };
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------
// Confirmação: o cliente digita o código no site. row = emissão mais
// recente da conta+propósito (ou null). Código errado conta tentativa;
// na 5ª o código morre. Expirado/usado/invalidado não conta tentativa
// (já está morto — punir digitação em código morto não protege nada).
// ---------------------------------------------------------------------
export function decideCodeConfirmation({ row, codeHash, now = Date.now() }) {
  if (!row) return { ok: false, reason: 'no_pending_code' };
  const hashOk = safeEqHex(codeHash, row.code_hash);
  if (row.consumed_at) return { ok: false, reason: hashOk ? 'already_used' : 'wrong_code' };
  if (row.invalidated_at) return { ok: false, reason: hashOk ? 'invalidated' : 'wrong_code' };
  if (new Date(row.expires_at).getTime() <= now) return { ok: false, reason: 'expired' };
  if (Number(row.attempts || 0) >= VERIFY_MAX_ATTEMPTS) {
    return { ok: false, reason: 'too_many_attempts', invalidate: true };
  }
  if (!hashOk) {
    const attempts = Number(row.attempts || 0) + 1;
    return {
      ok: false,
      reason: 'wrong_code',
      bumpAttempts: attempts,
      invalidate: attempts >= VERIFY_MAX_ATTEMPTS,
      attempts_left: Math.max(0, VERIFY_MAX_ATTEMPTS - attempts),
    };
  }
  return { ok: true, reason: 'ok' };
}

// ---------------------------------------------------------------------
// Janela de 24h da Meta: texto livre só se a última mensagem RECEBIDA
// do cliente no CRM tem menos de 24h. Sem contato/sem inbound = fechada
// (nunca conversou com a loja). Tolerância de 5 min pro relógio da Meta
// vir levemente à frente — mensagem que "chegou agora" abre a janela.
// ---------------------------------------------------------------------
export function isWhatsAppWindowOpen({ lastInboundAt, now = Date.now() }) {
  const t = lastInboundAt ? new Date(lastInboundAt).getTime() : NaN;
  if (!Number.isFinite(t)) return false;
  if (t > now + 5 * 60_000) return false;
  return now - t < WHATSAPP_WINDOW_MS;
}

// Texto que a LOJA envia. O código só existe aqui, na mensagem e na
// memória do processo — nunca em log, CRM ou resposta ao navegador.
export function verificationMessageText({ code, purpose }) {
  const acao = purpose === 'recover'
    ? 'recuperar a senha da sua conta'
    : 'confirmar seu número';
  return `Fluxo Outlet: seu código pra ${acao} é ${code}. ` +
    'Digita ele no site — vale por 10 minutos e só uma vez. ' +
    'Não compartilha com ninguém: a loja nunca pede esse código por aqui.';
}

// Registro no CRM é REDIGIDO: a equipe/agente vê que um código saiu,
// nunca qual. (Gravar o texto real vazaria o código pra tela do CRM.)
export const VERIFICATION_CRM_CONTENT = '[código de confirmação enviado pelo site]';

// ---------------------------------------------------------------------
// Assinatura interna Edge Function -> api/meta/whatsapp/send.js.
// Chave derivada da SUPABASE_SERVICE_ROLE_KEY (os dois lados já a têm:
// injetada na Edge, env na Vercel) — nenhum segredo novo. A assinatura
// cobre timestamp+telefone+propósito+código e vale 5 min; o replay
// dentro da janela cai na idempotência do CRM (mesma assinatura =
// mesmo idempotency_key = não reenvia).
// ---------------------------------------------------------------------
export function verificationSendSignature({ serviceRoleKey, timestamp, phone, purpose, code }) {
  return createHmac('sha256', derivedKey(serviceRoleKey, 'site-account-verify-send-v1'))
    .update(`${timestamp}.${phone}.${purpose}.${code}`)
    .digest('hex');
}

export function verifyVerificationSendSignature({
  serviceRoleKey, timestamp, phone, purpose, code, signature, now = Date.now(),
}) {
  const ts = Number(timestamp);
  if (!serviceRoleKey || !Number.isFinite(ts)) return false;
  if (Math.abs(now - ts) > 5 * 60_000) return false;
  const expected = verificationSendSignature({ serviceRoleKey, timestamp: ts, phone, purpose, code });
  return safeEqHex(signature, expected);
}

export function verificationSendIdempotencyKey(signature) {
  return `verify-send:${createHash('sha256').update(String(signature || '')).digest('hex')}`;
}

// ---------------------------------------------------------------------
// Núcleo do envio (send.js liga no CRM/Cloud API reais; teste usa fake).
// store: findContact(phone55) -> contato|null
//        lastInboundAt(contactId) -> ISO|null
//        findExistingSend(idempotencyKey) -> mensagem|null
//        recordPending({contactId, idempotencyKey, phoneNumberId})
//          -> mensagem (lança com code 23505 se já há texto pendente)
//        markSent(idempotencyKey, wamid) / markFailed(idempotencyKey, erro)
// sendText(phone55, texto) -> wamid (lança se a Meta recusar)
// Retorna { ok, sent?, duplicate? } ou { ok:false, status, error, code }.
// O código NUNCA aparece no retorno nem no registro do CRM.
// ---------------------------------------------------------------------
export async function sendVerificationCode({
  phone, purpose, code, idempotencyKey, store, sendText, phoneNumberId = null, now = Date.now(),
}) {
  const existente = await store.findExistingSend(idempotencyKey);
  if (existente) {
    if (existente.delivery_status === 'failed') {
      return { ok: false, status: 409, error: 'whatsapp_send_failed', code: 'duplicate_failed' };
    }
    return { ok: true, sent: true, duplicate: true };
  }

  const contato = await store.findContact(phone);
  const lastInboundAt = contato ? await store.lastInboundAt(contato.id) : null;
  if (!isWhatsAppWindowOpen({ lastInboundAt, now })) {
    // Fora da janela NÃO se envia texto livre. Quem resolve é o cliente
    // chamando a loja no WhatsApp (abre a janela) — ou, no futuro, um
    // template de autenticação aprovado (exige o sim da Vitoria).
    return { ok: false, status: 409, error: 'window_closed', code: 'template_required' };
  }

  let pendente;
  try {
    pendente = await store.recordPending({ contactId: contato.id, idempotencyKey, phoneNumberId });
  } catch (error) {
    if (String(error?.code || '').includes('23505')) {
      return { ok: false, status: 409, error: 'send_in_progress', code: 'send_pending' };
    }
    throw error;
  }
  if (!pendente?.id) throw new Error('Não foi possível registrar o envio do código.');

  try {
    const wamid = await sendText(phone, verificationMessageText({ code, purpose }));
    if (!wamid) throw new Error('A Meta não confirmou o identificador da mensagem.');
    await store.markSent(idempotencyKey, wamid);
    return { ok: true, sent: true };
  } catch (error) {
    await store.markFailed(idempotencyKey, error).catch(() => null);
    return {
      ok: false,
      status: 502,
      error: 'whatsapp_send_failed',
      code: error?.code ? String(error.code) : 'meta_send_failed',
    };
  }
}

// ---------------------------------------------------------------------
// Trava server-side do pagamento (espelho no mercado-pago): Pix/cartão
// só com conta logada, telefone verificado e telefone do pedido igual
// ao da conta. WhatsApp nunca passa por aqui.
// ---------------------------------------------------------------------
export function decideServerPaymentGate({ tokenPhone, account, orderPhone, bodyPhone }) {
  if (!tokenPhone) return { ok: false, status: 401, error: 'account_required' };
  if (!account) return { ok: false, status: 401, error: 'account_not_found' };
  if (!phonesMatchBR(tokenPhone, account.phone)) {
    return { ok: false, status: 403, error: 'phone_mismatch' };
  }
  if (!account.phone_verified_at) {
    return { ok: false, status: 403, error: 'phone_not_verified' };
  }
  if (!phonesMatchBR(orderPhone, account.phone) || (bodyPhone && !phonesMatchBR(bodyPhone, account.phone))) {
    return { ok: false, status: 403, error: 'phone_mismatch' };
  }
  return { ok: true };
}
