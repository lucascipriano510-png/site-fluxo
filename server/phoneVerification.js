// =====================================================================
// FLUXO OUTLET — Verificação reversa de telefone pelo WhatsApp
// (terreno pré-pagamento, 2026-12-18)
//
// O cliente prova que o número é dele ENVIANDO uma mensagem pra loja:
// o site gera um código curto de uso único (10 min) e um botão wa.me
// com o texto "Confirmar meu número: FLUXO-XXXXXX" já preenchido.
// O webhook do WhatsApp intercepta ANTES do agente, casa código +
// remetente == telefone da conta e marca phone_verified_at.
// Sem template Meta, sem custo, sem configuração na Meta: quem inicia
// a conversa é o cliente, dentro da janela normal.
//
// Este módulo é a fonte da verdade da lógica pura (Node/Vercel).
// As Edge Functions (Deno, arquivo único pra colar no painel) espelham
// canonicalPhoneBR/hash/decisões — mudou aqui, muda lá:
//   supabase/functions/site-account/index.ts
//   supabase/functions/mercado-pago/index.ts
// =====================================================================
import { createHash } from 'node:crypto';

// ---------------------------------------------------------------------
// Telefone canônico BR: DDD + número (11 dígitos com o 9, 10 no fixo).
// Aceita com/sem 55, com/sem o 9º dígito (a Meta tira o 9 do wa_id).
// É A forma de comparar/gravar telefone em conta, pedido e webhook.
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
// Código FLUXO-XXXXXX: 6 chars sem 0/O/1/I/L (cliente lê e confere).
// No banco vai só hash: lookup (acha a linha) + hash ligado à conta e
// ao propósito (confere). Código cru nunca é gravado nem logado.
// ---------------------------------------------------------------------
export const VERIFY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const VERIFY_TTL_MINUTES = 10;
export const VERIFY_MAX_ATTEMPTS = 5;
export const VERIFY_COOLDOWN_SECONDS = 60;
export const VERIFY_MAX_PER_HOUR = 5;

const sha256Hex = (input) => createHash('sha256').update(String(input)).digest('hex');

export function verificationLookupHash(code) {
  return sha256Hex(`fluxo-verify:${String(code || '').toUpperCase()}`);
}

export function verificationCodeHash(code, accountId, purpose) {
  return sha256Hex(`${String(code || '').toUpperCase()}:${accountId}:${purpose}`);
}

// Extrai o código de uma mensagem recebida. Só o formato exato conta;
// texto livre com "fluxo" no meio não intercepta conversa de cliente.
const CODE_RE = /\bFLUXO-([A-HJ-KM-NP-Z2-9]{6})\b/i;
export function extractVerificationCode(content) {
  const m = CODE_RE.exec(String(content || ''));
  return m ? m[1].toUpperCase() : null;
}

// ---------------------------------------------------------------------
// Decisão pura do webhook diante de uma mensagem com código.
// row = linha de site_phone_verifications achada pelo lookup (ou null).
//   ignore  -> não é código nosso (desconhecido): fluxo normal, o
//              agente/equipe vê a mensagem e pode ajudar.
//   consume -> código + remetente conferem: consome e verifica.
//   reject  -> código nosso mas inválido (expirado/reuso/remetente
//              divergente/tentativas): engole a mensagem (agente não
//              acorda), conta tentativa quando faz sentido.
// ---------------------------------------------------------------------
export function decideVerification({ row, code, senderPhone, now = Date.now() }) {
  if (!row) return { action: 'ignore', reason: 'unknown_code' };
  if (row.consumed_at) return { action: 'reject', reason: 'already_used', swallow: true };
  if (row.invalidated_at) return { action: 'reject', reason: 'invalidated', swallow: true };
  if (new Date(row.expires_at).getTime() <= now) {
    return { action: 'reject', reason: 'expired', swallow: true };
  }
  if (Number(row.attempts || 0) >= VERIFY_MAX_ATTEMPTS) {
    return { action: 'reject', reason: 'too_many_attempts', swallow: true };
  }
  if (verificationCodeHash(code, row.account_id, row.purpose) !== row.code_hash) {
    return { action: 'reject', reason: 'wrong_code', swallow: true, bumpAttempts: true };
  }
  if (!phonesMatchBR(senderPhone, row.phone)) {
    return { action: 'reject', reason: 'sender_mismatch', swallow: true, bumpAttempts: true };
  }
  return { action: 'consume', reason: 'ok', swallow: true };
}

// Consome via store injetável (webhook liga no PostgREST; teste usa fake).
// store: findByLookup(hash)->row|null
//        consumeRow(id, senderCanonical, nowIso)->bool (atômico: só
//          consome se ainda pendente e dentro da validade)
//        bumpAttempts(id, attempts, invalidate)->void
//        markAccountVerified(accountId, nowIso)->void
// Retorna { intercepted, verified, reason } — intercepted=true significa
// "não persistir no CRM / não acordar o agente".
export async function processVerificationMessage({ content, senderPhone, store, now = Date.now() }) {
  const code = extractVerificationCode(content);
  if (!code) return { intercepted: false, verified: false, reason: 'no_code' };

  let row;
  try {
    row = await store.findByLookup(verificationLookupHash(code));
  } catch {
    // Tabela ainda não existe (migration não rodou) ou banco fora:
    // NUNCA quebrar o WhatsApp por causa da verificação.
    return { intercepted: false, verified: false, reason: 'store_unavailable' };
  }

  const decision = decideVerification({ row, code, senderPhone, now });
  if (decision.action === 'ignore') return { intercepted: false, verified: false, reason: decision.reason };

  if (decision.action === 'reject') {
    if (decision.bumpAttempts && row) {
      const attempts = Number(row.attempts || 0) + 1;
      try {
        await store.bumpAttempts(row.id, attempts, attempts >= VERIFY_MAX_ATTEMPTS);
      } catch { /* tentativa não registrada não muda o destino da mensagem */ }
    }
    return { intercepted: true, verified: false, reason: decision.reason };
  }

  const nowIso = new Date(now).toISOString();
  let consumed = false;
  try {
    consumed = await store.consumeRow(row.id, canonicalPhoneBR(senderPhone), nowIso);
  } catch {
    return { intercepted: false, verified: false, reason: 'store_unavailable' };
  }
  if (!consumed) {
    // Corrida (webhook duplicado da Meta) ou expirou entre ler e gravar:
    // a outra entrega já resolveu; engole pra não acordar o agente.
    return { intercepted: true, verified: false, reason: 'already_used' };
  }
  try {
    await store.markAccountVerified(row.account_id, nowIso);
  } catch { /* código consumido é a prova; phone_verified_at é carimbo */ }
  return { intercepted: true, verified: true, reason: 'ok', purpose: row.purpose, accountId: row.account_id };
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
