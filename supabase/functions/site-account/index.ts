// Supabase Edge Function — site-account
// Conta do site Fluxo Outlet: TELEFONE + SENHA, com código de recuperação
// e confirmação de número pelo WhatsApp (terreno pré-pagamento, 2026-12-18).
//
// Ações (POST { action, ... }):
//   register {phone, name, password}            -> { token, profile, recovery }
//   login    {phone, password}                  -> { token, profile }
//   recover  {phone, recovery, newPassword}     -> { token, profile, recovery(NOVO) }
//   orders   {token}                            -> { orders } (account_id OU telefone legado)
//   me       {token}                            -> { profile }
//   verify_start   {token}                      -> { sent, expires_at, phone }
//   verify_confirm {token, code}                -> { verified, phone_verified_at, profile }
//   recover_whatsapp_start  {phone}             -> { sent, expires_at, phone }
//   recover_whatsapp_finish {phone, code, newPassword}
//                                               -> { token, profile, recovery(NOVO) }
//   verify_manual_request   {token}             -> { requested, phone } (fila da equipe)
//   verify_manual_status    {token}             -> { verified, pending, status }
//   verify_link_info        {link_token}        -> { valid, name, phone_masked, expires_at }
//   verify_link_confirm     {link_token}        -> { verified } (NUNCA token de sessão)
//
// Confirmação (correção da Vitoria, 2026-12-18): a LOJA envia um código
// numérico de 6 dígitos pro WhatsApp do cliente e ele DIGITA no site.
// Cliente nunca manda código pra loja; webhook não intercepta nada.
// Esta função emite o código (só HMAC no banco, NUNCA devolve o código
// ao navegador) e pede o envio ao endpoint existente da Vercel
// (api/meta/whatsapp/send.js, modo verification-code) com assinatura
// HMAC derivada da service key — sem api/ novo e sem segredo novo.
// Template de autenticação fluxo_codigo_acesso aprovado pela Meta em
// 2026-12-19 é o caminho principal dentro/fora da janela de 24h; sem
// template, texto livre só dentro da janela. Código: uso único, 10 min, cooldown 60s
// entre envios, máx. 5 emissões/hora, máx. 5 tentativas de digitação,
// código novo invalida o anterior.
//
// Link manual (2026-12-18, ponte até o template de autenticação
// aprovar; depois continua como fallback): fora da janela de 24h o
// código não sai, então o cliente pede a confirmação no site
// (verify_manual_request anota o pedido em site_verification_links,
// máx. 3/24h por conta) e a EQUIPE gera no admin um link de uso único
// (32 bytes, só sha256 no banco, vale 12h) e manda manualmente pelo
// WhatsApp pro número da conta. verify_link_info é público e NÃO
// consome (prefetch não queima o link; só primeiro nome + telefone
// mascarado). verify_link_confirm consome atomicamente e SÓ marca
// phone_verified_at — nunca devolve token de sessão (link não é
// login). Sem a migration do link, verify_manual_request responde
// 503 verification_not_configured (deploy fora de ordem não quebra).
// Espelho da lógica pura: server/verificationLink.js.
//
// profile.phone_verified_at: null = não verificado (ou migration ainda
// não rodou — nesse caso verification_available=false e verify_start
// responde 503 verification_not_configured; o site cai pro WhatsApp).
//
// Segurança:
// - senha e código de recuperação: PBKDF2-SHA256 120k iterações, salt aleatório;
// - comparação em tempo constante;
// - 5 erros seguidos (senha OU código) = conta travada por 15 min;
// - token = payload assinado com HMAC-SHA256 (chave derivada da service key),
//   validade 90 dias — pedidos SÓ saem pro dono do token;
// - telefone canônico DDD+número em tudo (espelho de
//   server/phoneVerification.js — mudou lá, muda aqui).
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const enc = new TextEncoder()
const MAX_ERROS = 5
const TRAVA_MIN = 15
const TOKEN_DIAS = 90
const VERIFY_TTL_MIN = 10
const VERIFY_COOLDOWN_S = 60
const VERIFY_MAX_HORA = 5
const VERIFY_MAX_TENTATIVAS = 5
// Endpoint de envio já existente na Vercel (sem api/ novo). SITE_URL é
// o secret que já existe pro Mercado Pago; sem ele, o domínio da loja.
const VERIFY_SEND_URL = Deno.env.get('VERIFY_SEND_URL') ??
  `${(Deno.env.get('SITE_URL') ?? 'https://www.fluxooutlet.com.br').replace(/\/$/, '')}/api/meta/whatsapp/send`

const b64 = (buf: Uint8Array) => btoa(String.fromCharCode(...buf))
const b64d = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const b64urlDecode = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))

async function pbkdf2(secret: string, salt: Uint8Array, iters: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iters, hash: 'SHA-256' }, key, 256)
  return new Uint8Array(bits)
}

async function hashSecret(secret: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iters = 120000
  const h = await pbkdf2(secret, salt, iters)
  return `pbkdf2$${iters}$${b64(salt)}$${b64(h)}`
}

function timingSafeEq(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i]
  return r === 0
}

async function verifySecret(secret: string, stored: string | null) {
  if (!stored) return false
  const [alg, itersS, saltB64, hashB64] = stored.split('$')
  if (alg !== 'pbkdf2') return false
  const h = await pbkdf2(secret, b64d(saltB64), Number(itersS))
  return timingSafeEq(h, b64d(hashB64))
}

let hmacKeyPromise: Promise<CryptoKey> | null = null
function hmacKey() {
  if (!hmacKeyPromise) {
    hmacKeyPromise = (async () => {
      const material = await crypto.subtle.digest('SHA-256', enc.encode(SERVICE_KEY + '::site-account-v1'))
      return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    })()
  }
  return hmacKeyPromise
}

async function makeToken(phone: string) {
  const payload = b64url(JSON.stringify({ p: phone, exp: Date.now() + TOKEN_DIAS * 24 * 3600 * 1000 }))
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(), enc.encode(payload)))
  return `${payload}.${b64(sig).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

async function phoneFromToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || !token.includes('.')) return null
  const [payload, sigPart] = token.split('.')
  let sig: Uint8Array
  try { sig = Uint8Array.from(b64urlDecode(sigPart), (c) => c.charCodeAt(0)) } catch { return null }
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(), sig, enc.encode(payload))
  if (!ok) return null
  try {
    const data = JSON.parse(b64urlDecode(payload))
    if (!data?.p || Date.now() > Number(data.exp)) return null
    return canonicalPhoneBR(String(data.p))
  } catch { return null }
}

// Código de recuperação legível: sem 0/O/1/I/L (cliente vai anotar no papel)
function genRecovery() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const pick = () => chars[crypto.getRandomValues(new Uint8Array(1))[0] % chars.length]
  const bloco = () => Array.from({ length: 4 }, pick).join('')
  return `FLX-${bloco()}-${bloco()}`
}

// Telefone canônico BR: DDD + número (espelho de server/phoneVerification.js)
function canonicalPhoneBR(value: unknown): string {
  let d = String(value ?? '').replace(/\D/g, '')
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2)
  if (d.length === 10 && /^[6789]/.test(d.slice(2))) d = `${d.slice(0, 2)}9${d.slice(2)}`
  return d
}
function phoneVariantsBR(value: unknown): string[] {
  const canon = canonicalPhoneBR(value)
  if (!canon) return []
  const out = new Set([canon, `55${canon}`])
  if (canon.length === 11 && canon[2] === '9') {
    const sem9 = canon.slice(0, 2) + canon.slice(3)
    out.add(sem9)
    out.add(`55${sem9}`)
  }
  return [...out]
}
const normPhone = canonicalPhoneBR

// Código de confirmação: 6 dígitos numéricos (a loja envia, o cliente
// digita no site). Rejection sampling: sem viés de módulo.
function genVerifyCode() {
  let out = ''
  while (out.length < 6) {
    const byte = crypto.getRandomValues(new Uint8Array(1))[0]
    if (byte >= 250) continue
    out += String(byte % 10)
  }
  return out
}

function normalizeVerifyCode(value: unknown): string | null {
  const d = String(value ?? '').replace(/\D/g, '')
  return d.length === 6 ? d : null
}

// HMAC com chave derivada da service key (espelho de
// server/phoneVerification.js — mudou lá, muda aqui).
async function hmacHex(label: string, message: string, base = SERVICE_KEY): Promise<string> {
  const material = await crypto.subtle.digest('SHA-256', enc.encode(`${base}::${label}`))
  const key = await crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)))
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const verifyCodeHash = (code: string, accountId: string, purpose: string) =>
  hmacHex('site-account-verify-code-v1', `${code}:${accountId}:${purpose}`)

function timingSafeEqHex(a: string, b: string) {
  if (!a || a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

// ── Link de confirmação manual (espelho de server/verificationLink.js) ──
const MANUAL_REQUEST_MAX_24H = 3
const MANUAL_REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000

// 32 bytes base64url = 43 caracteres; fora disso nem vira lookup.
function normalizeLinkToken(value: unknown): string | null {
  const token = String(value ?? '').trim()
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null
}

// Só o sha256 hex está no banco; o token cru nunca é gravado/logado.
async function linkTokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(token)))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Só os últimos 4 dígitos na tela pública do link.
function maskPhoneBR(value: unknown): string {
  const canon = canonicalPhoneBR(value)
  if (canon.length < 4) return '(••) •••••-••••'
  return `(••) •••••-${canon.slice(-4)}`
}

function firstNameOf(name: unknown): string {
  return (String(name ?? '').trim().split(/\s+/)[0] || '').slice(0, 60)
}

// Só 'sent' dentro do prazo é válido; sent sem expires_at falha fechado.
function decideLinkValidity(row: any, now = Date.now()): { valid: boolean; reason: string } {
  if (!row) return { valid: false, reason: 'not_found' }
  switch (row.status) {
    case 'pending': return { valid: false, reason: 'pending' }
    case 'consumed': return { valid: false, reason: 'consumed' }
    case 'cancelled': return { valid: false, reason: 'cancelled' }
    case 'expired': return { valid: false, reason: 'expired' }
    case 'sent': {
      const expires = row.expires_at ? new Date(row.expires_at).getTime() : NaN
      if (!Number.isFinite(expires) || expires <= now) return { valid: false, reason: 'expired' }
      return { valid: true, reason: 'ok' }
    }
    default: return { valid: false, reason: 'invalid' }
  }
}

// Tabela do link ainda não migrada (PostgREST PGRST205 / Postgres 42P01).
function isMissingLinksTable(error: any): boolean {
  if (!error) return false
  const code = String(error.code || '')
  if (code === 'PGRST205' || code === '42P01') return true
  const message = String(error.message || '')
  return /site_verification_links/.test(message)
    && /(does not exist|schema cache|could not find|não existe)/i.test(message)
}

// Pede à Vercel pra loja enviar o código no WhatsApp do cliente.
// Retorna { ok } ou { error, code, status } — o código vai só neste
// POST server-to-server assinado; nunca é logado nem volta ao site.
async function enviaCodigoWhatsApp(phone: string, purpose: string, code: string) {
  const timestamp = Date.now()
  // Segredo compartilhado dedicado: a service key injetada aqui pode
  // ser a chave nova (sb_secret) e a env da Vercel a legada — assinar
  // com ela gerava 401 no endpoint (2026-12-18).
  const signature = await hmacHex(
    'site-account-verify-send-v1',
    `${timestamp}.${phone}.${purpose}.${code}`,
    Deno.env.get('VERIFY_SEND_SECRET') ?? SERVICE_KEY,
  )
  let response: Response
  try {
    response = await fetch(VERIFY_SEND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-fluxo-verify-timestamp': String(timestamp),
        'x-fluxo-verify-signature': signature,
      },
      body: JSON.stringify({ type: 'verification-code', phone, purpose, code }),
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    return { error: 'Não consegui enviar o código agora. Tenta de novo em instantes.', code: 'whatsapp_send_failed', status: 502 }
  }
  const payload = await response.json().catch(() => ({}))
  if (response.ok && payload?.ok) return { ok: true }
  if (payload?.error === 'window_closed') {
    return {
      error: 'Pra loja te mandar o código, vocês precisam ter conversado no WhatsApp nas últimas 24h. Chama a loja lá (ou fecha pelo WhatsApp) e depois pede o código de novo aqui.',
      code: 'window_closed',
      template_required: true,
      status: 409,
    }
  }
  if (response.status === 503) {
    return { error: 'verification_not_configured', code: 'verification_not_configured', status: 503 }
  }
  console.error('[site-account] envio de código recusado:', response.status, payload?.error || '')
  return { error: 'Não consegui enviar o código agora. Tenta de novo em instantes.', code: 'whatsapp_send_failed', status: 502 }
}

serve(async (req) => {
  // x-client-info e apikey: o supabase-js manda esses headers no invoke()
  // do navegador — sem eles no preflight, o CORS derruba a chamada.
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type, x-client-info, apikey',
  }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const body = await req.json().catch(() => ({}))
    const action = String(body.action ?? '')
    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

    // Conta por telefone casando variantes legadas (55/sem-9). Se a
    // migration pré-pagamento ainda não rodou, phone_verified_at não
    // existe: cai pro select antigo e marca verification_available=false
    // em vez de quebrar login/pedidos.
    const getConta = async (phone: string) => {
      const variants = phoneVariantsBR(phone)
      const full = await supabase
        .from('site_accounts')
        .select('id, name, phone, password_hash, recovery_hash, failed_attempts, locked_until, phone_verified_at')
        .in('phone', variants)
        .limit(1)
        .maybeSingle()
      if (!full.error) {
        return full.data ? { ...full.data, verification_available: true } : null
      }
      const legacy = await supabase
        .from('site_accounts')
        .select('id, name, phone, password_hash, recovery_hash, failed_attempts, locked_until')
        .in('phone', variants)
        .limit(1)
        .maybeSingle()
      if (legacy.error) throw new Error(legacy.error.message)
      return legacy.data
        ? { ...legacy.data, phone_verified_at: null, verification_available: false }
        : null
    }
    const profileOf = (conta: any) => ({
      name: conta.name,
      phone: canonicalPhoneBR(conta.phone),
      phone_verified_at: conta.phone_verified_at ?? null,
      verification_available: conta.verification_available !== false,
    })
    const contaTravada = (conta: { locked_until: string | null }) =>
      conta.locked_until && new Date(conta.locked_until).getTime() > Date.now()
    const registraErro = async (conta: { id: string; failed_attempts: number }) => {
      const tentativas = (conta.failed_attempts ?? 0) + 1
      await supabase.from('site_accounts').update({
        failed_attempts: tentativas,
        locked_until: tentativas >= MAX_ERROS ? new Date(Date.now() + TRAVA_MIN * 60000).toISOString() : null,
        updated_at: new Date().toISOString(),
      }).eq('id', conta.id)
      return MAX_ERROS - tentativas
    }
    // Normaliza telefone legado gravado (55/sem-9) pra forma canônica
    // quando ela está livre — sem isso, conta antiga e pedido novo
    // nunca casam na trava do pagamento.
    const normalizaTelefone = async (conta: any) => {
      const canon = canonicalPhoneBR(conta.phone)
      if (conta.phone === canon) return canon
      const { data: ocupada } = await supabase
        .from('site_accounts').select('id').eq('phone', canon).maybeSingle()
      if (ocupada && ocupada.id !== conta.id) return conta.phone
      await supabase.from('site_accounts')
        .update({ phone: canon, updated_at: new Date().toISOString() }).eq('id', conta.id)
      conta.phone = canon
      return canon
    }

    // Emite o código E manda a loja enviar pro WhatsApp do cliente.
    // Retorna { sent, expires_at, phone } (NUNCA o código) ou
    // { error, code, status, retry_after_seconds }.
    // Cooldown de 60s conta do último código ENVIADO; o teto de
    // 5/hora conta todas as tentativas (trava anti-abuso, inclusive
    // janela fechada — recover_whatsapp_start não exige login).
    const emiteEEnviaCodigo = async (conta: any, purpose: 'verify' | 'recover') => {
      if (!conta.verification_available) {
        return { error: 'verification_not_configured', code: 'verification_not_configured', status: 503 }
      }
      const agora = Date.now()
      const { data: recentes, error: readError } = await supabase
        .from('site_phone_verifications')
        .select('id, created_at, sent_at')
        .eq('account_id', conta.id)
        .eq('purpose', purpose)
        .gte('created_at', new Date(agora - 3600_000).toISOString())
        .order('created_at', { ascending: false })
      if (readError) return { error: 'verification_not_configured', code: 'verification_not_configured', status: 503 }
      const lista = recentes ?? []
      if (lista.length >= VERIFY_MAX_HORA) {
        const maisAntiga = new Date(lista[lista.length - 1].created_at).getTime()
        return {
          error: 'Muitos códigos pedidos. Aguarde um pouco e tente de novo.',
          code: 'rate_limited',
          status: 429,
          retry_after_seconds: Math.max(1, Math.ceil((maisAntiga + 3600_000 - agora) / 1000)),
        }
      }
      const ultimoEnviado = lista.find((r: any) => r.sent_at)
      if (ultimoEnviado && agora - new Date(ultimoEnviado.sent_at).getTime() < VERIFY_COOLDOWN_S * 1000) {
        const retry = Math.ceil(
          (VERIFY_COOLDOWN_S * 1000 - (agora - new Date(ultimoEnviado.sent_at).getTime())) / 1000,
        )
        return {
          error: `Aguarde ${retry}s pra pedir outro código.`,
          code: 'cooldown',
          status: 429,
          retry_after_seconds: retry,
        }
      }
      // Código novo mata o anterior ainda pendente (um vivo por vez;
      // o índice único parcial da migration trava a corrida).
      await supabase.from('site_phone_verifications')
        .update({ invalidated_at: new Date(agora).toISOString() })
        .eq('account_id', conta.id).eq('purpose', purpose)
        .is('consumed_at', null).is('invalidated_at', null)

      const code = genVerifyCode()
      const phone = canonicalPhoneBR(conta.phone)
      const expiresAt = new Date(agora + VERIFY_TTL_MIN * 60_000).toISOString()
      const { data: inserted, error: insertError } = await supabase
        .from('site_phone_verifications')
        .insert([{
          account_id: conta.id,
          phone,
          purpose,
          code_hash: await verifyCodeHash(code, String(conta.id), purpose),
          expires_at: expiresAt,
        }])
        .select('id')
        .maybeSingle()
      if (insertError || !inserted) {
        return { error: 'verification_not_configured', code: 'verification_not_configured', status: 503 }
      }

      const envio: any = await enviaCodigoWhatsApp(phone, purpose, code)
      if (!envio.ok) {
        // Não chegou no WhatsApp: o código morre na hora (ninguém viu,
        // ninguém digita) e não gera cooldown pra próxima tentativa.
        await supabase.from('site_phone_verifications')
          .update({ invalidated_at: new Date().toISOString() })
          .eq('id', inserted.id)
        return envio
      }
      await supabase.from('site_phone_verifications')
        .update({ sent_at: new Date().toISOString() })
        .eq('id', inserted.id)
      return { sent: true, expires_at: expiresAt, phone }
    }

    // Confere o código DIGITADO no site contra a emissão mais recente
    // da conta+propósito. Erro conta tentativa (5ª invalida). Sucesso
    // consome atomicamente (uso único mesmo com clique duplo).
    // Retorna { ok, row } ou { error, code, status, attempts_left }.
    const confirmaCodigo = async (conta: any, purpose: 'verify' | 'recover', code: string) => {
      const { data: rows, error: readError } = await supabase
        .from('site_phone_verifications')
        .select('id, code_hash, attempts, expires_at, consumed_at, invalidated_at')
        .eq('account_id', conta.id)
        .eq('purpose', purpose)
        .order('created_at', { ascending: false })
        .limit(1)
      if (readError) return { error: 'verification_not_configured', code: 'verification_not_configured', status: 503 }
      const row = rows?.[0]
      if (!row) {
        return { error: 'Nenhum código ativo. Pede um código novo.', code: 'no_pending_code', status: 409 }
      }
      const hashOk = timingSafeEqHex(
        await verifyCodeHash(code, String(conta.id), purpose),
        row.code_hash,
      )
      if (row.consumed_at) {
        return { error: 'Esse código já foi usado. Pede um novo.', code: 'already_used', status: 401 }
      }
      if (row.invalidated_at) {
        return {
          error: hashOk ? 'Esse código foi substituído por um mais novo. Usa o último que chegou.' : 'Código incorreto. Confere os 6 dígitos e tenta de novo.',
          code: hashOk ? 'invalidated' : 'wrong_code',
          status: 401,
        }
      }
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        return { error: 'Esse código venceu. Pede um novo.', code: 'expired', status: 401 }
      }
      if (Number(row.attempts || 0) >= VERIFY_MAX_TENTATIVAS) {
        await supabase.from('site_phone_verifications')
          .update({ invalidated_at: new Date().toISOString() }).eq('id', row.id)
        return { error: 'Muitas tentativas erradas. Pede um código novo.', code: 'too_many_attempts', status: 401 }
      }
      if (!hashOk) {
        const attempts = Number(row.attempts || 0) + 1
        const invalida = attempts >= VERIFY_MAX_TENTATIVAS
        await supabase.from('site_phone_verifications')
          .update({
            attempts,
            ...(invalida ? { invalidated_at: new Date().toISOString() } : {}),
          })
          .eq('id', row.id)
        return {
          error: invalida
            ? 'Muitas tentativas erradas. Pede um código novo.'
            : 'Código incorreto. Confere os 6 dígitos e tenta de novo.',
          code: 'wrong_code',
          status: 401,
          attempts_left: Math.max(0, VERIFY_MAX_TENTATIVAS - attempts),
        }
      }
      const agoraIso = new Date().toISOString()
      const { data: consumido } = await supabase
        .from('site_phone_verifications')
        .update({ consumed_at: agoraIso })
        .eq('id', row.id)
        .is('consumed_at', null)
        .is('invalidated_at', null)
        .gt('expires_at', agoraIso)
        .select('id')
      if (!consumido?.length) {
        return { error: 'Esse código já foi usado. Pede um novo.', code: 'already_used', status: 401 }
      }
      return { ok: true, row }
    }

    // ── REGISTER ─────────────────────────────────────────────────────
    if (action === 'register') {
      const phone = normPhone(body.phone)
      const name = String(body.name ?? '').trim()
      const password = String(body.password ?? '')
      if (phone.length < 10 || phone.length > 11) return json({ error: 'WhatsApp inválido (use DDD + número).' }, 400)
      if (name.length < 2) return json({ error: 'Informe seu nome.' }, 400)
      if (password.length < 6) return json({ error: 'Senha muito curta (mínimo 6 caracteres).' }, 400)

      const existing = await getConta(phone)
      if (existing) return json({ error: 'Já existe conta com esse WhatsApp. Entre com sua senha ou recupere o acesso.' }, 409)

      const recovery = genRecovery()
      const { data: inserted, error } = await supabase.from('site_accounts').insert([{
        phone,
        name,
        password_hash: await hashSecret(password),
        recovery_hash: await hashSecret(recovery),
      }]).select('id, name, phone').maybeSingle()
      if (error) throw new Error(error.message)

      // Conta nova nasce NÃO verificada: verificação é o passo do
      // pagamento online (ou do perfil), nunca parede pro WhatsApp.
      const conta = inserted ?? { name, phone }
      return json({
        token: await makeToken(phone),
        profile: { name: conta.name, phone, phone_verified_at: null, verification_available: true },
        recovery,
      })
    }

    // ── LOGIN ────────────────────────────────────────────────────────
    if (action === 'login') {
      const phone = normPhone(body.phone)
      const password = String(body.password ?? '')
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'WhatsApp ou senha incorretos.' }, 401)
      if (contaTravada(conta)) return json({ error: `Muitas tentativas. Aguarde ${TRAVA_MIN} minutos e tente de novo.` }, 429)

      if (!(await verifySecret(password, conta.password_hash))) {
        const restam = await registraErro(conta)
        return json({ error: restam > 0 ? 'WhatsApp ou senha incorretos.' : `Conta travada por ${TRAVA_MIN} min (muitas tentativas).` }, 401)
      }

      await supabase.from('site_accounts').update({ failed_attempts: 0, locked_until: null, updated_at: new Date().toISOString() }).eq('id', conta.id)
      const canon = await normalizaTelefone(conta)
      return json({ token: await makeToken(canon), profile: profileOf(conta) })
    }

    // ── RECOVER (código de recuperação -> senha nova + código NOVO) ──
    if (action === 'recover') {
      const phone = normPhone(body.phone)
      const recovery = String(body.recovery ?? '').trim().toUpperCase()
      const newPassword = String(body.newPassword ?? '')
      if (newPassword.length < 6) return json({ error: 'Senha nova muito curta (mínimo 6 caracteres).' }, 400)

      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Código de recuperação inválido.' }, 401)
      if (contaTravada(conta)) return json({ error: `Muitas tentativas. Aguarde ${TRAVA_MIN} minutos e tente de novo.` }, 429)

      if (!(await verifySecret(recovery, conta.recovery_hash))) {
        const restam = await registraErro(conta)
        return json({ error: restam > 0 ? 'Código de recuperação inválido.' : `Conta travada por ${TRAVA_MIN} min (muitas tentativas).` }, 401)
      }

      // código é de uso único: senha nova + código NOVO
      const novoCodigo = genRecovery()
      const { error } = await supabase.from('site_accounts').update({
        password_hash: await hashSecret(newPassword),
        recovery_hash: await hashSecret(novoCodigo),
        failed_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      }).eq('id', conta.id)
      if (error) throw new Error(error.message)

      const canon = await normalizaTelefone(conta)
      return json({ token: await makeToken(canon), profile: profileOf(conta), recovery: novoCodigo })
    }

    // ── VERIFY_START (logado: a loja envia o código pro WhatsApp) ────
    if (action === 'verify_start') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      if (conta.phone_verified_at) {
        return json({ ok: true, already_verified: true, phone_verified_at: conta.phone_verified_at, phone: canonicalPhoneBR(conta.phone) })
      }
      const emitido: any = await emiteEEnviaCodigo(conta, 'verify')
      if (emitido.error) return json(emitido, emitido.status)
      return json({ ok: true, ...emitido })
    }

    // ── VERIFY_CONFIRM (cliente digita o código que a loja enviou) ───
    if (action === 'verify_confirm') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const code = normalizeVerifyCode(body.code)
      if (!code) return json({ error: 'Digita os 6 dígitos do código.', code: 'invalid_code' }, 400)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      if (conta.phone_verified_at) {
        return json({
          ok: true, already_verified: true, verified: true,
          phone_verified_at: conta.phone_verified_at, profile: profileOf(conta),
        })
      }
      const confirmado: any = await confirmaCodigo(conta, 'verify', code)
      if (confirmado.error) return json(confirmado, confirmado.status)
      const agoraIso = new Date().toISOString()
      const { error } = await supabase.from('site_accounts')
        .update({ phone_verified_at: agoraIso, updated_at: agoraIso })
        .eq('id', conta.id)
      if (error) throw new Error(error.message)
      conta.phone_verified_at = agoraIso
      return json({
        ok: true, verified: true, phone_verified_at: agoraIso, profile: profileOf(conta),
      })
    }

    // ── RECOVER_WHATSAPP_START (esqueci minha senha) ────────────────
    // Receber o código no WhatsApp prova a posse do número: NÃO exige
    // phone_verified_at prévio (ao redefinir, o número fica confirmado).
    // Resposta genérica: número sem conta recebe o mesmo formato, sem
    // envio, pra não revelar se existe cadastro naquele WhatsApp.
    if (action === 'recover_whatsapp_start') {
      const phone = normPhone(body.phone)
      if (phone.length < 10) return json({ error: 'WhatsApp inválido (use DDD + número).' }, 400)
      const conta = await getConta(phone)
      if (!conta) {
        return json({
          ok: true, sent: true, phone,
          expires_at: new Date(Date.now() + VERIFY_TTL_MIN * 60_000).toISOString(),
        })
      }
      const emitido: any = await emiteEEnviaCodigo(conta, 'recover')
      if (emitido.error) return json(emitido, emitido.status)
      return json({ ok: true, ...emitido })
    }

    // ── RECOVER_WHATSAPP_FINISH (código digitado vira senha nova) ────
    if (action === 'recover_whatsapp_finish') {
      const phone = normPhone(body.phone)
      const code = normalizeVerifyCode(body.code)
      const newPassword = String(body.newPassword ?? '')
      if (newPassword.length < 6) return json({ error: 'Senha nova muito curta (mínimo 6 caracteres).' }, 400)
      if (!code) return json({ error: 'Digita os 6 dígitos do código.', code: 'invalid_code' }, 400)

      const conta = await getConta(phone)
      // Erro genérico: não revela se o número tem conta ou não.
      const generico = {
        error: 'Código incorreto ou vencido. Confere os 6 dígitos ou pede um código novo.',
        code: 'wrong_code',
      }
      if (!conta) return json(generico, 401)

      const confirmado: any = await confirmaCodigo(conta, 'recover', code)
      if (confirmado.error) {
        // Rate-limit/tentativas continuam explícitos (não revelam conta:
        // só quem recebeu código chega aqui); o resto vira genérico.
        if (['too_many_attempts'].includes(confirmado.code)) {
          return json(confirmado, confirmado.status)
        }
        return json({ ...generico, attempts_left: confirmado.attempts_left ?? null }, 401)
      }

      const novoCodigo = genRecovery()
      const agoraIso = new Date().toISOString()
      const { error } = await supabase.from('site_accounts').update({
        password_hash: await hashSecret(newPassword),
        recovery_hash: await hashSecret(novoCodigo),
        failed_attempts: 0,
        locked_until: null,
        // Provou posse do número recebendo o código: fica confirmado.
        phone_verified_at: conta.phone_verified_at ?? agoraIso,
        updated_at: agoraIso,
      }).eq('id', conta.id)
      if (error) throw new Error(error.message)
      conta.phone_verified_at = conta.phone_verified_at ?? agoraIso

      const canon = await normalizaTelefone(conta)
      return json({ token: await makeToken(canon), profile: profileOf(conta), recovery: novoCodigo })
    }

    // ── VERIFY_MANUAL_REQUEST (logado: anota pedido pra equipe) ──────
    // Cliente sem janela de 24h pede a confirmação; a equipe gera o
    // link no admin e manda manualmente no WhatsApp da conta. Aqui só
    // nasce a linha 'pending' SEM token — token só existe no admin.
    if (action === 'verify_manual_request') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      if (conta.phone_verified_at) {
        return json({
          ok: true, already_verified: true, verified: true, requested: false,
          phone: canonicalPhoneBR(conta.phone),
        })
      }
      if (!conta.verification_available) {
        return json({ error: 'verification_not_configured', code: 'verification_not_configured' }, 503)
      }
      const agora = Date.now()
      const { data: recentes, error: readError } = await supabase
        .from('site_verification_links')
        .select('id, created_at')
        .eq('account_id', conta.id)
        .gte('created_at', new Date(agora - MANUAL_REQUEST_WINDOW_MS).toISOString())
        .order('created_at', { ascending: false })
      if (readError) {
        if (isMissingLinksTable(readError)) {
          return json({ error: 'verification_not_configured', code: 'verification_not_configured' }, 503)
        }
        throw new Error(readError.message)
      }
      const lista = recentes ?? []
      if (lista.length >= MANUAL_REQUEST_MAX_24H) {
        const maisAntiga = new Date(lista[lista.length - 1].created_at).getTime()
        return json({
          error: 'Você já pediu a confirmação algumas vezes hoje. A loja vai te chamar no WhatsApp — se não chamar, fala com a gente por lá.',
          code: 'rate_limited',
          retry_after_seconds: Math.max(1, Math.ceil((maisAntiga + MANUAL_REQUEST_WINDOW_MS - agora) / 1000)),
        }, 429)
      }
      // Pedido novo cancela o ativo anterior (um vivo por conta; o
      // índice único parcial da migration trava a corrida).
      const { error: cancelError } = await supabase.from('site_verification_links')
        .update({ status: 'cancelled', updated_at: new Date(agora).toISOString() })
        .eq('account_id', conta.id)
        .in('status', ['pending', 'sent'])
      if (cancelError) {
        if (isMissingLinksTable(cancelError)) {
          return json({ error: 'verification_not_configured', code: 'verification_not_configured' }, 503)
        }
        throw new Error(cancelError.message)
      }
      const phoneCanon = canonicalPhoneBR(conta.phone)
      const { data: inserted, error: insertError } = await supabase
        .from('site_verification_links')
        .insert([{ account_id: conta.id, phone: phoneCanon, status: 'pending' }])
        .select('id, requested_at')
        .maybeSingle()
      if (insertError || !inserted) {
        if (isMissingLinksTable(insertError)) {
          return json({ error: 'verification_not_configured', code: 'verification_not_configured' }, 503)
        }
        // Corrida de dois cliques: o outro pedido já está na fila.
        if (String(insertError?.code || '') === '23505') {
          return json({ ok: true, requested: true, status: 'pending', phone: phoneCanon })
        }
        throw new Error(insertError?.message || 'Não foi possível anotar o pedido.')
      }
      return json({
        ok: true, requested: true, status: 'pending',
        phone: phoneCanon, requested_at: inserted.requested_at,
      })
    }

    // ── VERIFY_MANUAL_STATUS (logado: a tela acompanha o pedido) ─────
    if (action === 'verify_manual_status') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      if (conta.phone_verified_at) {
        return json({ ok: true, verified: true, pending: false, status: 'verified' })
      }
      const { data: rows, error: readError } = await supabase
        .from('site_verification_links')
        .select('status, requested_at, sent_at, expires_at')
        .eq('account_id', conta.id)
        .order('requested_at', { ascending: false })
        .limit(1)
      if (readError) {
        // Polling não pode virar loop de erro se a migration não rodou.
        if (isMissingLinksTable(readError)) {
          return json({ ok: true, verified: false, pending: false, status: null, not_configured: true })
        }
        throw new Error(readError.message)
      }
      const row = rows?.[0]
      if (!row) return json({ ok: true, verified: false, pending: false, status: null })
      // Sent vencido lê como expirado sem mutar a linha na leitura.
      const status = row.status === 'sent' && !decideLinkValidity(row).valid
        ? 'expired'
        : row.status
      return json({
        ok: true,
        verified: false,
        pending: status === 'pending' || status === 'sent',
        status,
        requested_at: row.requested_at,
        sent_at: row.sent_at,
        expires_at: row.expires_at,
      })
    }

    // ── VERIFY_LINK_INFO (público: abrir o link NÃO consome) ─────────
    // Prefetch do WhatsApp/navegador só lê. Mostra primeiro nome +
    // telefone mascarado pra pessoa reconhecer a conta; nunca o
    // telefone completo, nunca sessão.
    if (action === 'verify_link_info') {
      const linkToken = normalizeLinkToken(body.link_token)
      if (!linkToken) return json({ ok: true, valid: false, reason: 'invalid' })
      const { data: row, error: readError } = await supabase
        .from('site_verification_links')
        .select('id, account_id, phone, status, expires_at')
        .eq('token_hash', await linkTokenHash(linkToken))
        .maybeSingle()
      if (readError) {
        if (isMissingLinksTable(readError)) {
          return json({ ok: true, valid: false, reason: 'not_configured' })
        }
        throw new Error(readError.message)
      }
      const validade = decideLinkValidity(row)
      if (!validade.valid) return json({ ok: true, valid: false, reason: validade.reason })
      const { data: conta } = await supabase
        .from('site_accounts')
        .select('name')
        .eq('id', row.account_id)
        .maybeSingle()
      if (!conta) return json({ ok: true, valid: false, reason: 'not_found' })
      return json({
        ok: true,
        valid: true,
        name: firstNameOf(conta.name),
        phone_masked: maskPhoneBR(row.phone),
        expires_at: row.expires_at,
      })
    }

    // ── VERIFY_LINK_CONFIRM (público: consome e SÓ verifica) ─────────
    // Consumo atômico: só quem virar sent->consumed dentro do prazo
    // confirma; clique duplo/replay cai em 0 linhas. O retorno nunca
    // traz token de sessão — o link prova o número, não é login.
    if (action === 'verify_link_confirm') {
      const linkToken = normalizeLinkToken(body.link_token)
      if (!linkToken) {
        return json({ ok: false, verified: false, error: 'Link inválido.', reason: 'invalid' }, 400)
      }
      const agoraIso = new Date().toISOString()
      const tokenHash = await linkTokenHash(linkToken)
      const { data: consumidos, error: updateError } = await supabase
        .from('site_verification_links')
        .update({ status: 'consumed', consumed_at: agoraIso, updated_at: agoraIso })
        .eq('token_hash', tokenHash)
        .eq('status', 'sent')
        .gt('expires_at', agoraIso)
        .select('id, account_id')
      if (updateError) {
        if (isMissingLinksTable(updateError)) {
          return json({ error: 'verification_not_configured', code: 'verification_not_configured' }, 503)
        }
        throw new Error(updateError.message)
      }
      const consumido = consumidos?.[0]
      if (!consumido) {
        const { data: row } = await supabase
          .from('site_verification_links')
          .select('status, expires_at')
          .eq('token_hash', tokenHash)
          .maybeSingle()
        const reason = decideLinkValidity(row).reason
        const mensagens: Record<string, string> = {
          consumed: 'Esse link já foi usado. Se o número ainda não confirmou, pede um novo no site.',
          expired: 'Esse link venceu. Pede um novo no site que a loja manda outro.',
          cancelled: 'Esse link foi cancelado. Pede um novo no site que a loja manda outro.',
          pending: 'Esse link ainda não está ativo. Fala com a loja no WhatsApp.',
        }
        return json({
          ok: false, verified: false, reason,
          error: mensagens[reason] || 'Link inválido. Confere se copiou o endereço inteiro.',
        }, 409)
      }
      const { error: contaError } = await supabase.from('site_accounts')
        .update({ phone_verified_at: agoraIso, updated_at: agoraIso })
        .eq('id', consumido.account_id)
      if (contaError) {
        // Não deixa link queimado sem verificação: tenta devolver o
        // link pra 'sent' pra pessoa confirmar de novo.
        await supabase.from('site_verification_links')
          .update({ status: 'sent', consumed_at: null, updated_at: new Date().toISOString() })
          .eq('id', consumido.id)
          .eq('status', 'consumed')
        throw new Error(contaError.message)
      }
      // Nenhum outro pedido ativo da conta sobrevive à confirmação.
      await supabase.from('site_verification_links')
        .update({ status: 'cancelled', updated_at: agoraIso })
        .eq('account_id', consumido.account_id)
        .in('status', ['pending', 'sent'])
        .neq('id', consumido.id)
      return json({ ok: true, verified: true, phone_verified_at: agoraIso })
    }

    // ── ORDERS (token válido; account_id OU telefone legado) ─────────
    // Pedido nunca some: pago online carimba account_id, mas pedido
    // antigo (só telefone, talvez com 55/sem-9) continua aparecendo.
    if (action === 'orders') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      const variants = phoneVariantsBR(phone)
      // Cliente vê pagamento E etapa do kanban (recebido/separado/
      // pronto_retirada/enviado/entregue + timestamps) em Meus Pedidos.
      const paymentSelect =
        'id, order_number, created_at, status, value, items, ' +
        'payment_method, payment_status, payment_amount, payment_reserved_until, paid_at'
      const fullSelect = paymentSelect +
        ', fulfillment_status, separated_at, ready_at, shipped_at, ' +
        'delivered_at, fulfillment_updated_at'
      const runQuery = async (select: string, withAccount: boolean) => {
        let q = supabase.from('orders').select(select)
        q = withAccount && conta
          ? q.or(`account_id.eq.${conta.id},phone.in.(${variants.join(',')})`)
          : q.in('phone', variants)
        return q.order('created_at', { ascending: false }).limit(30)
      }
      // Degrada em escada se alguma migration (kanban/pagamento/
      // account_id) ainda não rodou — pedido nunca some da conta.
      let result = await runQuery(fullSelect, true)
      if (result.error) result = await runQuery(paymentSelect, true)
      if (result.error) result = await runQuery(paymentSelect, false)
      if (result.error) result = await runQuery('id, order_number, created_at, status, value, items', false)
      if (result.error) throw new Error(result.error.message)
      return json({ orders: result.data ?? [] })
    }

    // ── ME (valida sessão ao abrir o site) ───────────────────────────
    if (action === 'me') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada.' }, 401)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      return json({ profile: profileOf(conta) })
    }

    return json({ error: 'Ação desconhecida.' }, 400)
  } catch (err) {
    console.error('[site-account] erro:', err)
    return json({ error: 'Erro interno. Tenta de novo em instantes.' }, 500)
  }
})
