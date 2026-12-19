// =====================================================================
// FLUXO OUTLET — Link de confirmação manual do número (2026-12-18)
//
// Ponte enquanto o template de AUTENTICAÇÃO da Meta não aprova: fora
// da janela de 24h a loja não envia o código de 6 dígitos, então o
// cliente pede a confirmação no site (verify_manual_request), o
// pedido fica em site_verification_links como 'pending' e a EQUIPE
// gera o link no admin e manda manualmente pelo WhatsApp pro número
// da conta. Quem abre /?confirmar=<token> e confirma prova posse do
// número (phone_verified_at). Depois do template, segue como fallback.
//
// Travas:
//   * token = 32 bytes aleatórios base64url, gerado SÓ no admin
//     (api/admin/orders.js) e devolvido UMA vez pra equipe copiar;
//     no banco vai só o sha256 hex — nunca o token cru, nunca em log;
//   * link vale 12h, uso único (consumo atômico na Edge Function);
//   * regenerar sobrescreve o hash: o link anterior morre na hora;
//   * abrir o link (verify_link_info) NÃO consome (prefetch de
//     WhatsApp/navegador não queima o link) e só mostra primeiro nome
//     + telefone mascarado;
//   * confirmar o link SÓ verifica o número — nunca devolve token de
//     sessão (link não é login).
//
// Este módulo é a fonte da verdade da lógica pura (Node/Vercel).
// A Edge Function (Deno, arquivo único) espelha hash, máscara e a
// decisão de validade — mudou aqui, muda lá:
//   supabase/functions/site-account/index.ts
// =====================================================================
import { createHash, randomBytes } from 'node:crypto';
import { canonicalPhoneBR } from './phoneVerification.js';

export const VERIFICATION_LINK_TTL_HOURS = 12;
export const VERIFICATION_LINK_TTL_MS = VERIFICATION_LINK_TTL_HOURS * 60 * 60 * 1000;
export const VERIFICATION_LINK_TOKEN_BYTES = 32;
// Pedidos manuais por conta em 24h (cada pedido é trabalho da equipe;
// o teto evita fila de spam sem travar quem errou o número uma vez).
export const MANUAL_REQUEST_MAX_PER_24H = 3;
export const MANUAL_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;

export const VERIFICATION_LINK_STATUSES = ['pending', 'sent', 'consumed', 'expired', 'cancelled'];
export const VERIFICATION_LINK_ACTIVE_STATUSES = ['pending', 'sent'];

// 32 bytes = 43 caracteres base64url sem padding. Formato fechado:
// qualquer outra coisa nem chega a virar lookup no banco.
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function normalizeVerificationLinkToken(value) {
  const token = String(value ?? '').trim();
  return TOKEN_RE.test(token) ? token : null;
}

export function isValidVerificationLinkToken(value) {
  return normalizeVerificationLinkToken(value) !== null;
}

// Gerado no admin, uma vez. randomBytesFn injetável só pro teste.
export function generateVerificationLinkToken(randomBytesFn = randomBytes) {
  return randomBytesFn(VERIFICATION_LINK_TOKEN_BYTES).toString('base64url');
}

// Só o hash vai pro banco. Token de 256 bits em sha256 puro é seguro
// (diferente do código de 6 dígitos, que precisa de HMAC): não há
// força bruta viável contra 2^256, mesmo com a tabela vazada.
export function hashVerificationLinkToken(token) {
  const normalized = normalizeVerificationLinkToken(token);
  if (!normalized) return null;
  return createHash('sha256').update(normalized).digest('hex');
}

export function verificationLinkExpiresAt(now = Date.now()) {
  return new Date(now + VERIFICATION_LINK_TTL_MS).toISOString();
}

export function buildVerificationLinkUrl(siteUrl, token) {
  const base = String(siteUrl || 'https://www.fluxooutlet.com.br').replace(/\/+$/, '');
  return `${base}/?confirmar=${token}`;
}

// Telefone mascarado pra tela pública do link: só os últimos 4
// dígitos aparecem (o cliente reconhece o número dele; quem achou o
// link não aprende o telefone inteiro).
export function maskPhoneBR(value) {
  const canon = canonicalPhoneBR(value);
  if (canon.length < 4) return '(••) •••••-••••';
  return `(••) •••••-${canon.slice(-4)}`;
}

export function firstNameOf(name) {
  const first = String(name ?? '').trim().split(/\s+/)[0] || '';
  return first.slice(0, 60);
}

export function isActiveVerificationLinkStatus(status) {
  return VERIFICATION_LINK_ACTIVE_STATUSES.includes(status);
}

// Validade do link pra verify_link_info/confirm. row = linha achada
// pelo hash (ou null). Só 'sent' dentro do prazo é válido: pending
// ainda não tem link, consumed já foi usado, cancelled/expired
// encerraram. Sent sem expires_at é inválido (falha fechada).
export function decideVerificationLinkValidity({ row, now = Date.now() }) {
  if (!row) return { valid: false, reason: 'not_found' };
  switch (row.status) {
    case 'pending':
      return { valid: false, reason: 'pending' };
    case 'consumed':
      return { valid: false, reason: 'consumed' };
    case 'cancelled':
      return { valid: false, reason: 'cancelled' };
    case 'expired':
      return { valid: false, reason: 'expired' };
    case 'sent': {
      const expires = row.expires_at ? new Date(row.expires_at).getTime() : NaN;
      if (!Number.isFinite(expires) || expires <= now) {
        return { valid: false, reason: 'expired' };
      }
      return { valid: true, reason: 'ok' };
    }
    default:
      return { valid: false, reason: 'invalid' };
  }
}

// Rate-limit do pedido manual: máx. 3 pedidos/24h por conta, contando
// TODAS as linhas criadas na janela (inclusive canceladas/consumidas —
// é trabalho da equipe do mesmo jeito). rows = created_at na janela,
// mais recente primeiro.
export function decideManualRequestRate({ rows, now = Date.now() }) {
  const lista = (Array.isArray(rows) ? rows : [])
    .filter((r) => {
      const t = new Date(r?.created_at).getTime();
      return Number.isFinite(t) && now - t < MANUAL_REQUEST_WINDOW_MS;
    });
  if (lista.length < MANUAL_REQUEST_MAX_PER_24H) return { ok: true };
  const maisAntiga = Math.min(...lista.map((r) => new Date(r.created_at).getTime()));
  const retry = Math.max(1, Math.ceil((maisAntiga + MANUAL_REQUEST_WINDOW_MS - now) / 1000));
  return { ok: false, reason: 'rate_limited', retry_after_seconds: retry };
}

// Tabela ainda não migrada (deploy fora de ordem não pode quebrar):
// PostgREST responde PGRST205 (schema cache) e o Postgres 42P01.
export function isMissingVerificationLinksTable(error) {
  if (!error) return false;
  const code = String(error.code || '');
  if (code === 'PGRST205' || code === '42P01') return true;
  const message = String(error.message || error.databaseMessage || '');
  return /site_verification_links/.test(message)
    && /(does not exist|schema cache|could not find|não existe)/i.test(message);
}
