// Supabase Edge Function — site-account
// Conta do site Fluxo Outlet: TELEFONE + SENHA, com código de recuperação
// e verificação reversa pelo WhatsApp (terreno pré-pagamento, 2026-12-18).
//
// Ações (POST { action, ... }):
//   register {phone, name, password}            -> { token, profile, recovery }
//   login    {phone, password}                  -> { token, profile }
//   recover  {phone, recovery, newPassword}     -> { token, profile, recovery(NOVO) }
//   orders   {token}                            -> { orders } (account_id OU telefone legado)
//   me       {token}                            -> { profile }
//   verify_start  {token}                       -> { code, expires_at, phone }
//   verify_status {token}                       -> { verified, phone_verified_at }
//   recover_whatsapp_start  {phone}             -> { code, expires_at, phone }
//   recover_whatsapp_finish {phone, code, newPassword}
//                                               -> { token, profile, recovery(NOVO) }
//
// Verificação reversa: o site mostra o código e um botão wa.me com
// "Confirmar meu número: FLUXO-XXXXXX" pronto; o cliente ENVIA, o webhook
// do WhatsApp (api/meta/whatsapp/webhook.js) intercepta antes do agente,
// casa código + remetente == telefone da conta e marca phone_verified_at.
// Sem template Meta, sem custo. Código: uso único, 10 min, só hash no
// banco, cooldown 60s, máx. 5/hora, código novo invalida o anterior.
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

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(input))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Código de verificação FLUXO-XXXXXX (só os 6 chars; prefixo é do texto)
function genVerifyCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  let out = ''
  while (out.length < 6) {
    const byte = crypto.getRandomValues(new Uint8Array(1))[0]
    if (byte >= 248) continue // rejection sampling: sem viés de módulo
    out += chars[byte % chars.length]
  }
  return out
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

    // Emite código de verificação com cooldown/rate-limit. Retorna
    // { code, expires_at } ou { error, status, retry_after_seconds }.
    const emiteCodigo = async (conta: any, purpose: 'verify' | 'recover') => {
      if (!conta.verification_available) {
        return { error: 'verification_not_configured', status: 503 }
      }
      const agora = Date.now()
      const { data: recentes, error: readError } = await supabase
        .from('site_phone_verifications')
        .select('id, created_at, consumed_at, invalidated_at')
        .eq('account_id', conta.id)
        .eq('purpose', purpose)
        .gte('created_at', new Date(agora - 3600_000).toISOString())
        .order('created_at', { ascending: false })
      if (readError) return { error: 'verification_not_configured', status: 503 }
      const lista = recentes ?? []
      if (lista.length >= VERIFY_MAX_HORA) {
        return { error: 'Muitas tentativas de confirmação. Aguarde um pouco e tente de novo.', status: 429 }
      }
      const ultimo = lista[0]
      if (ultimo && agora - new Date(ultimo.created_at).getTime() < VERIFY_COOLDOWN_S * 1000) {
        const retry = Math.ceil(
          (VERIFY_COOLDOWN_S * 1000 - (agora - new Date(ultimo.created_at).getTime())) / 1000,
        )
        return {
          error: `Aguarde ${retry}s pra gerar outro código.`,
          status: 429,
          retry_after_seconds: retry,
        }
      }
      // Código novo mata o anterior ainda pendente (um vivo por vez).
      await supabase.from('site_phone_verifications')
        .update({ invalidated_at: new Date(agora).toISOString() })
        .eq('account_id', conta.id).eq('purpose', purpose)
        .is('consumed_at', null).is('invalidated_at', null)

      const code = genVerifyCode()
      const expiresAt = new Date(agora + VERIFY_TTL_MIN * 60_000).toISOString()
      const { error: insertError } = await supabase.from('site_phone_verifications').insert([{
        account_id: conta.id,
        phone: canonicalPhoneBR(conta.phone),
        purpose,
        code_lookup: await sha256Hex(`fluxo-verify:${code}`),
        code_hash: await sha256Hex(`${code}:${conta.id}:${purpose}`),
        expires_at: expiresAt,
      }])
      if (insertError) return { error: 'verification_not_configured', status: 503 }
      return { code, expires_at: expiresAt, phone: canonicalPhoneBR(conta.phone) }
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

    // ── VERIFY_START (logado: gera código p/ confirmar o número) ─────
    if (action === 'verify_start') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      if (conta.phone_verified_at) {
        return json({ ok: true, already_verified: true, phone_verified_at: conta.phone_verified_at, phone: canonicalPhoneBR(conta.phone) })
      }
      const emitido = await emiteCodigo(conta, 'verify')
      if (emitido.error) return json(emitido, emitido.status)
      return json({ ok: true, ...emitido })
    }

    // ── VERIFY_STATUS (polling enquanto cliente manda no WhatsApp) ───
    if (action === 'verify_status') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada.' }, 404)
      return json({
        ok: true,
        verified: !!conta.phone_verified_at,
        phone_verified_at: conta.phone_verified_at ?? null,
        verification_available: conta.verification_available !== false,
        profile: profileOf(conta),
      })
    }

    // ── RECOVER_WHATSAPP_START (conta VERIFICADA recupera por posse) ─
    // Quem já provou o número pode recuperar mandando o código do
    // próprio WhatsApp — a prova é o remetente, não o código digitado.
    if (action === 'recover_whatsapp_start') {
      const phone = normPhone(body.phone)
      if (phone.length < 10) return json({ error: 'WhatsApp inválido (use DDD + número).' }, 400)
      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada pra esse WhatsApp.' }, 404)
      if (!conta.phone_verified_at) {
        return json({
          error: 'Esse número ainda não foi confirmado na conta. Usa o código de recuperação ou chama a loja no WhatsApp.',
          code: 'phone_not_verified',
        }, 403)
      }
      const emitido = await emiteCodigo(conta, 'recover')
      if (emitido.error) return json(emitido, emitido.status)
      return json({ ok: true, ...emitido })
    }

    // ── RECOVER_WHATSAPP_FINISH (código consumido vira senha nova) ───
    if (action === 'recover_whatsapp_finish') {
      const phone = normPhone(body.phone)
      const code = String(body.code ?? '').trim().toUpperCase().replace(/^FLUXO-/, '')
      const newPassword = String(body.newPassword ?? '')
      if (newPassword.length < 6) return json({ error: 'Senha nova muito curta (mínimo 6 caracteres).' }, 400)
      if (!/^[A-Z2-9]{6}$/.test(code)) return json({ error: 'Código inválido.' }, 400)

      const conta = await getConta(phone)
      if (!conta) return json({ error: 'Conta não encontrada pra esse WhatsApp.' }, 404)

      const { data: rows, error: readError } = await supabase
        .from('site_phone_verifications')
        .select('id, account_id, phone, purpose, code_hash, consumed_at, password_reset_at')
        .eq('code_lookup', await sha256Hex(`fluxo-verify:${code}`))
        .order('created_at', { ascending: false })
        .limit(1)
      if (readError) return json({ error: 'verification_not_configured' }, 503)
      const row = rows?.[0]
      const hashOk = row && row.code_hash === await sha256Hex(`${code}:${row.account_id}:recover`)
      if (!row || !hashOk || row.purpose !== 'recover' || String(row.account_id) !== String(conta.id)) {
        return json({ error: 'Código inválido.' }, 401)
      }
      if (!row.consumed_at) {
        // Ainda não chegou no WhatsApp da loja (ou veio de outro número).
        return json({ error: 'Ainda não recebemos sua mensagem no WhatsApp da loja. Envia de novo e aguarda uns segundos.', code: 'not_consumed' }, 409)
      }
      if (row.password_reset_at) return json({ error: 'Esse código já foi usado. Gera um novo.' }, 401)
      if (Date.now() - new Date(row.consumed_at).getTime() > 15 * 60_000) {
        return json({ error: 'Esse código venceu. Gera um novo.' }, 401)
      }

      const novoCodigo = genRecovery()
      const { error } = await supabase.from('site_accounts').update({
        password_hash: await hashSecret(newPassword),
        recovery_hash: await hashSecret(novoCodigo),
        failed_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      }).eq('id', conta.id)
      if (error) throw new Error(error.message)
      await supabase.from('site_phone_verifications')
        .update({ password_reset_at: new Date().toISOString() }).eq('id', row.id)

      const canon = await normalizaTelefone(conta)
      return json({ token: await makeToken(canon), profile: profileOf(conta), recovery: novoCodigo })
    }

    // ── ORDERS (token válido; account_id OU telefone legado) ─────────
    // Pedido nunca some: pago online carimba account_id, mas pedido
    // antigo (só telefone, talvez com 55/sem-9) continua aparecendo.
    if (action === 'orders') {
      const phone = await phoneFromToken(body.token)
      if (!phone) return json({ error: 'Sessão expirada. Entre de novo.' }, 401)
      const conta = await getConta(phone)
      const variants = phoneVariantsBR(phone)
      const fullSelect =
        'id, order_number, created_at, status, value, items, ' +
        'payment_method, payment_status, payment_amount, payment_reserved_until, paid_at'
      const runQuery = async (select: string, withAccount: boolean) => {
        let q = supabase.from('orders').select(select)
        q = withAccount && conta
          ? q.or(`account_id.eq.${conta.id},phone.in.(${variants.join(',')})`)
          : q.in('phone', variants)
        return q.order('created_at', { ascending: false }).limit(30)
      }
      // Degrada em escada se migration (pagamento/account_id) não rodou.
      let result = await runQuery(fullSelect, true)
      if (result.error) result = await runQuery(fullSelect, false)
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
