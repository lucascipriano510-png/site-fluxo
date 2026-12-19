// Link de confirmação manual (2026-12-18): ponte até o template de
// autenticação aprovar. Cliente pede no site, equipe gera o link no
// admin e manda manualmente no WhatsApp; abrir não consome, confirmar
// consome uma vez e SÓ verifica o número (nunca vira login).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  VERIFICATION_LINK_TTL_HOURS,
  VERIFICATION_LINK_TTL_MS,
  VERIFICATION_LINK_TOKEN_BYTES,
  MANUAL_REQUEST_MAX_PER_24H,
  normalizeVerificationLinkToken,
  isValidVerificationLinkToken,
  generateVerificationLinkToken,
  hashVerificationLinkToken,
  verificationLinkExpiresAt,
  buildVerificationLinkUrl,
  maskPhoneBR,
  firstNameOf,
  isActiveVerificationLinkStatus,
  decideVerificationLinkValidity,
  decideManualRequestRate,
  isMissingVerificationLinksTable,
} from '../server/verificationLink.js';

const AGORA = Date.parse('2026-12-18T12:00:00Z');
// Token fixo no formato real (43 chars base64url) só pra teste.
const TOKEN = 'A'.repeat(42) + 'B';

const fonte = (caminho) => readFileSync(new URL(caminho, import.meta.url), 'utf8');
const edge = fonte('../supabase/functions/site-account/index.ts');
const admin = fonte('../api/admin/orders.js');
const migration = fonte('../supabase/migrations/20261218_link_confirmacao_manual.sql');

// Bloco de uma action da Edge Function (do marcador até a próxima action).
function blocoEdge(marcador, proximo) {
  const inicio = edge.indexOf(marcador);
  assert.ok(inicio >= 0, `action ${marcador} existe`);
  const fim = proximo ? edge.indexOf(proximo, inicio) : edge.length;
  assert.ok(fim > inicio, `bloco ${marcador} termina antes de ${proximo}`);
  return edge.slice(inicio, fim);
}

test('token: 32 bytes aleatórios base64url (43 chars), único a cada geração', () => {
  assert.equal(VERIFICATION_LINK_TOKEN_BYTES, 32);
  const a = generateVerificationLinkToken();
  const b = generateVerificationLinkToken();
  assert.equal(a.length, 43);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  assert.ok(isValidVerificationLinkToken(a));
  // Gerador injetável: 32 bytes zerados viram base64url determinístico.
  const fixo = generateVerificationLinkToken((n) => Buffer.alloc(n));
  assert.equal(fixo, 'A'.repeat(43));
});

test('token: formato fechado — lixo nem vira lookup', () => {
  assert.equal(normalizeVerificationLinkToken(TOKEN), TOKEN);
  assert.equal(normalizeVerificationLinkToken(`  ${TOKEN}  `), TOKEN);
  assert.equal(normalizeVerificationLinkToken('curto'), null);
  assert.equal(normalizeVerificationLinkToken('A'.repeat(44)), null);
  assert.equal(normalizeVerificationLinkToken(`${'A'.repeat(42)}+`), null); // + não é base64url
  assert.equal(normalizeVerificationLinkToken(`${'A'.repeat(42)}/`), null);
  assert.equal(normalizeVerificationLinkToken(''), null);
  assert.equal(normalizeVerificationLinkToken(null), null);
  assert.equal(normalizeVerificationLinkToken(undefined), null);
});

test('hash: sha256 hex do token, determinístico e sem revelar o token', () => {
  const hash = hashVerificationLinkToken(TOKEN);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, hashVerificationLinkToken(TOKEN));
  assert.notEqual(hash, hashVerificationLinkToken('B'.repeat(43)));
  assert.ok(!hash.includes(TOKEN));
  assert.equal(hashVerificationLinkToken('lixo'), null);
  assert.equal(hashVerificationLinkToken(''), null);
});

test('TTL do link: 12h a partir da geração', () => {
  assert.equal(VERIFICATION_LINK_TTL_HOURS, 12);
  assert.equal(VERIFICATION_LINK_TTL_MS, 12 * 60 * 60 * 1000);
  assert.equal(
    verificationLinkExpiresAt(AGORA),
    new Date(AGORA + 12 * 60 * 60 * 1000).toISOString(),
  );
});

test('URL do link: /?confirmar=<token>, com ou sem SITE_URL/barra final', () => {
  assert.equal(
    buildVerificationLinkUrl(undefined, TOKEN),
    `https://www.fluxooutlet.com.br/?confirmar=${TOKEN}`,
  );
  assert.equal(
    buildVerificationLinkUrl('https://www.fluxooutlet.com.br/', TOKEN),
    `https://www.fluxooutlet.com.br/?confirmar=${TOKEN}`,
  );
  assert.equal(
    buildVerificationLinkUrl('https://exemplo.com///', TOKEN),
    `https://exemplo.com/?confirmar=${TOKEN}`,
  );
});

test('máscara de telefone: só os últimos 4 dígitos aparecem', () => {
  assert.equal(maskPhoneBR('34999998888'), '(••) •••••-8888');
  assert.equal(maskPhoneBR('5534999998888'), '(••) •••••-8888');
  assert.equal(maskPhoneBR('(34) 99999-8888'), '(••) •••••-8888');
  const mascara = maskPhoneBR('34987654321');
  assert.ok(mascara.endsWith('4321'));
  assert.ok(!mascara.includes('34'), 'DDD não vaza');
  assert.ok(!mascara.includes('98765'), 'meio do número não vaza');
  assert.equal(maskPhoneBR(''), '(••) •••••-••••');
});

test('primeiro nome: só o primeiro, sem espaço sobrando', () => {
  assert.equal(firstNameOf('Maria Clara Souza'), 'Maria');
  assert.equal(firstNameOf('  João  '), 'João');
  assert.equal(firstNameOf(''), '');
  assert.equal(firstNameOf(null), '');
});

test('validade: sent dentro do prazo é o único válido', () => {
  const futuro = new Date(AGORA + 3600_000).toISOString();
  assert.deepEqual(
    decideVerificationLinkValidity({ row: { status: 'sent', expires_at: futuro }, now: AGORA }),
    { valid: true, reason: 'ok' },
  );
  assert.equal(isActiveVerificationLinkStatus('pending'), true);
  assert.equal(isActiveVerificationLinkStatus('sent'), true);
  assert.equal(isActiveVerificationLinkStatus('consumed'), false);
});

test('validade: pending/consumed/cancelled/expired/ausente não confirmam', () => {
  const futuro = new Date(AGORA + 3600_000).toISOString();
  const casos = [
    [null, 'not_found'],
    [{ status: 'pending', expires_at: null }, 'pending'],
    [{ status: 'consumed', expires_at: futuro }, 'consumed'],
    [{ status: 'cancelled', expires_at: futuro }, 'cancelled'],
    [{ status: 'expired', expires_at: futuro }, 'expired'],
    [{ status: 'sent', expires_at: new Date(AGORA - 1000).toISOString() }, 'expired'],
    [{ status: 'sent', expires_at: new Date(AGORA).toISOString() }, 'expired'], // no limite, venceu
    [{ status: 'sent', expires_at: null }, 'expired'], // sem prazo falha fechado
    [{ status: 'sent', expires_at: 'lixo' }, 'expired'],
    [{ status: 'desconhecido', expires_at: futuro }, 'invalid'],
  ];
  for (const [row, reason] of casos) {
    assert.deepEqual(
      decideVerificationLinkValidity({ row, now: AGORA }),
      { valid: false, reason },
      `status=${row?.status} deveria ser ${reason}`,
    );
  }
});

test('rate-limit do pedido manual: máx. 3 pedidos em 24h por conta', () => {
  assert.equal(MANUAL_REQUEST_MAX_PER_24H, 3);
  const rows = (horasAtras) => horasAtras.map((h) => ({
    created_at: new Date(AGORA - h * 3600_000).toISOString(),
  }));
  assert.equal(decideManualRequestRate({ rows: [], now: AGORA }).ok, true);
  assert.equal(decideManualRequestRate({ rows: rows([1, 2]), now: AGORA }).ok, true);
  const bloqueado = decideManualRequestRate({ rows: rows([1, 2, 3]), now: AGORA });
  assert.equal(bloqueado.ok, false);
  assert.equal(bloqueado.reason, 'rate_limited');
  assert.ok(bloqueado.retry_after_seconds > 0);
  // Pedido com mais de 24h sai da janela e libera.
  assert.equal(decideManualRequestRate({ rows: rows([1, 2, 25]), now: AGORA }).ok, true);
});

test('tabela ausente é detectada (deploy fora de ordem não quebra)', () => {
  assert.equal(isMissingVerificationLinksTable({ code: 'PGRST205' }), true);
  assert.equal(isMissingVerificationLinksTable({ code: '42P01' }), true);
  assert.equal(isMissingVerificationLinksTable({
    message: "Could not find the table 'public.site_verification_links' in the schema cache",
  }), true);
  assert.equal(isMissingVerificationLinksTable({ code: '23505', message: 'duplicate key' }), false);
  assert.equal(isMissingVerificationLinksTable(null), false);
});

test('trava: verify_link_confirm consome atomicamente e NUNCA devolve sessão', () => {
  const bloco = blocoEdge("action === 'verify_link_confirm'", '// ── ORDERS');
  assert.ok(bloco.includes("status: 'consumed'"), 'consome virando status');
  assert.ok(bloco.includes(".eq('token_hash', tokenHash)"), 'lookup pelo hash');
  assert.ok(bloco.includes(".eq('status', 'sent')"), 'só consome se ainda sent');
  assert.ok(bloco.includes(".gt('expires_at', agoraIso)"), 'só consome dentro do prazo');
  assert.ok(bloco.includes('phone_verified_at'), 'marca a verificação na conta');
  assert.ok(!bloco.includes('makeToken'), 'link não é login: nenhum token de sessão nasce aqui');
  assert.ok(!/token:\s*await/.test(bloco), 'resposta não carrega token de sessão');
  assert.ok(!bloco.includes('profile'), 'resposta não carrega perfil/telefone completo');
});

test('trava: verify_link_info é leitura pura (prefetch não consome, sem telefone completo)', () => {
  const bloco = blocoEdge("action === 'verify_link_info'", "action === 'verify_link_confirm'");
  assert.ok(!bloco.includes('.update('), 'info não muta nada');
  assert.ok(!bloco.includes('.insert('), 'info não insere nada');
  assert.ok(!bloco.includes("status: 'consumed'"), 'info não consome o link');
  assert.ok(bloco.includes('phone_masked: maskPhoneBR(row.phone)'), 'só telefone mascarado');
  assert.ok(bloco.includes('name: firstNameOf(conta.name)'), 'só primeiro nome');
  assert.ok(!/phone:\s*row\.phone/.test(bloco), 'telefone completo nunca volta');
  assert.ok(!bloco.includes('makeToken'), 'info não devolve sessão');
});

test('trava: pedido manual exige sessão, respeita rate-limit e nasce pending sem token', () => {
  const bloco = blocoEdge("action === 'verify_manual_request'", "action === 'verify_manual_status'");
  assert.ok(bloco.includes('phoneFromToken(body.token)'), 'sessão válida obrigatória');
  assert.ok(bloco.includes('MANUAL_REQUEST_MAX_24H'), 'teto de pedidos aplicado');
  assert.ok(bloco.includes("status: 'pending'"), 'pedido nasce pending');
  assert.ok(!bloco.includes('token_hash'), 'token só nasce no admin, nunca no pedido');
  assert.ok(bloco.includes('verification_not_configured'), 'sem migration responde 503');
  assert.ok(bloco.includes('503'), 'status 503 sem a tabela');
});

test('trava: admin gera token uma vez, grava só o hash e nunca loga o link', () => {
  assert.ok(admin.includes('generateVerificationLinkToken()'), 'token gerado no admin');
  assert.ok(
    admin.includes('token_hash: hashVerificationLinkToken(token)'),
    'no banco vai só o sha256',
  );
  assert.ok(admin.includes('buildVerificationLinkUrl(process.env.SITE_URL, token)'));
  assert.ok(admin.includes('verificationLinkExpiresAt'), 'expiração de 12h aplicada');
  assert.ok(admin.includes("mode === 'verification_links'"), 'lista da fila existe');
  assert.ok(admin.includes("action === 'verification_link_generate'"));
  assert.ok(admin.includes("action === 'verification_link_cancel'"));
  assert.ok(admin.includes('requireMetaAdmin(req)'), 'auth admin existente protege tudo');
  assert.ok(!/console\.(log|error|warn)\([^)]*(token|link)/i.test(admin), 'token/link nunca em log');
  const selectLista = admin.match(/LINK_SELECT = '([^']+)'/)[1];
  assert.ok(!selectLista.includes('token_hash'), 'lista da fila não expõe nem o hash');
  assert.ok(admin.includes('not_configured: true'), 'sem migration a lista não quebra');
});

test('trava: migration aditiva, RLS fechada e um ativo por conta', () => {
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.site_verification_links'));
  assert.ok(migration.includes("CHECK (status IN ('pending', 'sent', 'consumed', 'expired', 'cancelled'))"));
  assert.ok(migration.includes('token_hash text'), 'hash nullable (pending sem token)');
  assert.ok(migration.includes('CREATE UNIQUE INDEX IF NOT EXISTS site_verification_links_token_hash_uidx'));
  assert.ok(migration.includes('CREATE UNIQUE INDEX IF NOT EXISTS site_verification_links_one_active_idx'));
  assert.ok(migration.includes("WHERE status IN ('pending', 'sent')"), 'um ativo por conta');
  assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(migration.includes('REVOKE ALL ON TABLE public.site_verification_links FROM PUBLIC, anon, authenticated'));
  assert.ok(migration.includes('TO service_role'));
  assert.ok(migration.includes('REFERENCES public.site_accounts(id)'), 'FK pra conta');
  assert.ok(!/DROP TABLE|TRUNCATE/i.test(migration), 'nada destrutivo');
});
