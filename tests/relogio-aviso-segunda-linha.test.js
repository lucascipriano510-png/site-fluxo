import assert from 'node:assert/strict';
import { WATCH_SECOND_LINE_NOTICE, watchSecondLineNoticeAllowed } from '../api/meta/whatsapp/agent-send.js';

const now = Date.parse('2026-12-26T16:56:00.000Z');
const photo = (cor, minAgo = 1, extra = {}) => ({
  direction: 'outbound', sender: 'agent', message_type: 'image', delivery_status: 'sent',
  message_at: new Date(now - minAgo * 60000).toISOString(),
  content: `[foto url=https://exemplo.supabase.co/storage/v1/object/public/product-images/interno/relogios/patek-primeira-${cor}.jpg]\nRelógio Patek Philippe primeira linha ${cor} — 249,90`,
  ...extra,
});
const greeting = { direction: 'outbound', sender: 'agent', message_type: 'text', delivery_status: 'sent', message_at: new Date(now - 2 * 60000).toISOString(), content: 'Boa tarde! Vi que você veio pelo anúncio do relógio. Agora só tem Patek aqui, já te mando as fotos e os valores.' };
const inbound = { direction: 'inbound', sender: null, message_type: 'text', message_at: new Date(now - 3 * 60000).toISOString(), content: 'tem relógio?' };
// CRM devolve desc: última foto primeiro
const sequence = [photo('verde'), photo('branco'), photo('azul'), photo('preto'), greeting, inbound];

assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: sequence, nowMs: now }), true, 'sequência completa libera');
assert.equal(watchSecondLineNoticeAllowed({ text: 'segunda linha 179,90 azul branco verde sem foto quase idêntico', rows: sequence, nowMs: now }), false, 'texto diferente bloqueia');
assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: sequence.slice(1), nowMs: now }), false, 'faltando foto bloqueia');
assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: [photo('verde'), photo('verde'), photo('azul'), photo('preto'), greeting], nowMs: now }), false, 'cor repetida bloqueia');
assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: [photo('verde', 11), photo('branco'), photo('azul'), photo('preto')], nowMs: now }), false, 'sequência velha bloqueia');
assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: [photo('verde', 1, { sender: null }), photo('branco'), photo('azul'), photo('preto')], nowMs: now }), false, 'foto da humana bloqueia');
assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: [photo('verde', 1, { content: '[foto url=https://exemplo/foto-site.jpg]\nRelógio Patek Philippe primeira linha verde — 249,90' }), photo('branco'), photo('azul'), photo('preto')], nowMs: now }), false, 'foto fora do registro interno bloqueia');
assert.equal(watchSecondLineNoticeAllowed({ text: WATCH_SECOND_LINE_NOTICE, rows: [{ direction: 'outbound', sender: 'agent', message_type: 'text', delivery_status: 'sent', message_at: new Date(now - 60000).toISOString(), content: WATCH_SECOND_LINE_NOTICE }, ...sequence], nowMs: now }), false, 'aviso repetido bloqueia');
console.log('relogio-aviso-segunda-linha: 8/8 ok');
