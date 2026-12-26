// =====================================================================
// FLUXO OUTLET — Rota do agente (Muse) para responder no WhatsApp.
// POST /api/meta/whatsapp/agent-send
//
// GET na mesma rota (sem segredo, sem PII) responde só {pending, count,
// oldest_wait_minutes}: diz se há conversa precisando de resposta do
// agente. É o gatilho que acorda o agente — fica aqui e não numa rota
// nova porque o plano Hobby da Vercel limita a 12 funções serverless.
//
// O Muse não tem login de admin da loja, então esta rota autentica com o
// mesmo segredo compartilhado da webhook-meta (header x-webhook-secret).
// Ela existe só para o piloto de atendimento do agente, com travas no
// servidor — mesmo que quem chame erre, a loja fica protegida:
//
//   1. Só responde dentro da janela de 24h da Meta (última mensagem do
//      cliente há menos de 24h). Fora dela, só template aprovado.
//   2. Só responde se a ÚLTIMA mensagem da conversa for do cliente.
//      Se a loja (ou o agente) já respondeu e o cliente não voltou, não
//      manda outra — sem interromper conversa humana em andamento.
//      Trava de reação (2026-12-09): se a última mensagem do cliente
//      for só reação (risada, só emoji, "ok", "valeu"), não é pendente
//      — o agente nem é acordado, então nenhum worker consegue
//      reengajar um fio já encerrado. Pergunta de verdade continua
//      pendente normalmente.
//   3. Um envio pendente por contato (igual à rota de envio do painel).
//   4. (Sem limite diário: a Vitoria pediu para tirar a trava em
//      2026-12-08, porque ela travava o envio das fotos dos produtos.
//      As outras travas — janela 24h, última inbound, 1 pendente,
//      máx. 50 por acionamento — continuam valendo, e a Muse monitora
//      os envios e intervém se o agente fizer rolo.)
//   5. Texto curto (máx. 1000 caracteres) e só texto.
//   6. Idempotência por request_id (UUID): repetir a chamada não duplica.
//
// A mensagem é registrada no CRM antes do envio e marcada sent/failed
// depois, igual à rota /api/meta/whatsapp/send.
//
// Foto: o corpo aceita também { image_url, caption } — a rota envia a
// imagem (URL pública) com a legenda. A foto responde à pergunta do
// cliente, ou complementa uma resposta do agente enviada há até 10 min
// (ex.: texto + foto do produto). A foto conta no limite diário junto
// com os textos.
//
// Follow-up de quem sumiu (2026-12-17, ordem da Vitoria): o corpo aceita
// { follow_up: true } com texto — UM toque pra quem parou depois de
// preço/foto/tamanho, ainda dentro da janela de 24h. Travas no servidor:
// janela aberta (trava 1), última mensagem da loja há pelo menos 2h
// (silêncio real, não atropela conversa em andamento) e só texto. O
// "um toque só por conversa" é controlado pelo log do agente de
// follow-up (~/workspace/fluxooutlet/agencia/follow-up-log.md); aqui o
// silêncio mínimo de 2h impede repetição imediata mesmo se quem chama
// errar. Fora da janela continua proibido: só template aprovado.
// =====================================================================
import { getServerSupabaseConfig, sendJson } from '../../../server/whatsappAdmin.js';
import {
  WhatsAppCloudError,
  graphRequest,
  loadConnectedWhatsApp,
  sendWhatsAppImage,
  sendWhatsAppText,
} from '../../../server/whatsappCloudApi.js';
import {
  crmStoreRequest,
  getContactByPhone,
  linkMetaMessageId,
  normalizedPhone,
  safeText,
  updateMessage,
} from '../../../server/whatsappCrmStore.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const BUSINESS_WAIT_MS = 15 * 60 * 1000;
const REFERRAL_WAIT_MS = 6 * 60 * 1000; // lead de anúncio: meta 6 min (auditoria 2026-12-19, Jefferson esperou 31)
const SALES_WAIT_MS = 6 * 60 * 1000; // assunto de venda: agente entra em 6 min de vácuo
const TEAM_CONDUCTING_GAP_MS = 30 * 60 * 1000; // equipe respondeu até 30 min antes do cliente: conversa humana ativa
const TEAM_ABANDON_MS = 60 * 60 * 1000; // equipe conduzia mas sumiu há 1h: agente resgata, cliente não fica órfão

// Assunto de venda (peça/tamanho/preço/foto/compra) acorda em 6 min;
// saudação/informação geral (onde fica, horário) espera 15. Áudio/foto
// sem texto é sinal de compra: 6 min.
export function isSalesIntent(text) {
  if (text == null || !String(text).trim()) return true;
  const t = String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /\b(camisa|camiseta|polo|calca|bermuda|short|kit|conjunto|tenis|sapatenis|bone|oculos|chinelo|cinto|relogio|bag|bolsa|jaqueta|moletom|preco|valor|quanto|tamanho|numero|foto|fotos|tem|quero|comprar|compra|pix|cartao|parcela|parcelar|entrega|entregar|envia|enviar|frete|separa|separar|reserva|reservar|provar|experimentar|estoque|disponivel|modelo|marca|cor|preta|preto|branca|branco|azul|vermelha|vermelho|verde|amarela|amarelo|cinza|bege|dourada|dourado|prata|gg|g1|m|g|p)\b/.test(t)
    || /\b(3[4-9]|4[0-9]|5[0-2])\b/.test(t);
}

// Saudação levinha (Vitoria 2026-12-19 16:56, correção 16:57 "isso
// anúncio"): SÓ lead de anúncio sem pedido específico saúda NA HORA,
// sem esperar 6 min — adianta o atendimento. Cliente comum só
// cumprimentou mantém o relógio atual (15 min, equipe primeiro). Pedido
// específico (peça/tamanho/preço) não vira saudação: relógio de venda.
// Equipe já respondeu, encerramento e reação: silêncio, não saúda por cima.
// Decisão pura de "devido" do pending, testável sem CRM:
// reação/encerramento = nunca; madrugada/teste/agentOwned = imediato;
// saudação levinha de anúncio sem saída anterior = imediato;
// equipe conduzindo = agente fora (até 1h de vácuo, depois
// resgata); referral ou venda = 6 min; resto 15.
// Foto citada (2026-12-19, caso Freitas): o conteúdo interno da foto
// enviada pelo agente guarda a URL da imagem + legenda. Sem a URL, a
// citação do cliente (context.id -> esta mensagem) resolvia só pra
// legenda (nome/cor/preço, sem SKU — legenda não leva REF). Com a URL,
// a foto casa com o foto_leve do índice e vira SKU exato. O cliente
// continua vendo só a legenda; o marcador é só do CRM.
export function buildOutboundContent({ imageUrl = '', caption = '', text = '' } = {}) {
  if (!imageUrl) return text;
  const marker = `[foto url=${imageUrl}]`;
  return caption ? `${marker}\n${caption}` : marker;
}

export function pendingDue({ ageMs, overnight = false, isTest = false, agentOwned = false, isReferral = false, content = null, teamConducting = false, hasOutbound = false }) {
  if (isReactionOnly(content)) return false;
  if (overnight || isTest || agentOwned) return true;
  if (teamConducting && ageMs < TEAM_ABANDON_MS) return false;
  // Saudação levinha imediata SÓ anúncio: ninguém da loja falou ainda
  // nesta conversa (sem saída nas últimas 24h) e não pede peça/preço.
  if (!hasOutbound && isReferral && !isSalesIntent(content)) return true;
  const waitMs = isReferral || isSalesIntent(content) ? SALES_WAIT_MS : BUSINESS_WAIT_MS;
  return ageMs >= waitMs;
}
const FOLLOW_UP_MS = 10 * 60 * 1000;
// Aviso segunda linha do relógio (correção 2026-12-26, caso Antônio
// final 0029): a sequência aprovada é saudação + 4 fotos Patek primeira
// linha + aviso, na mesma rodada. Foto já tinha exceção de complemento
// (10 min), texto não — o aviso esbarrava na trava "última mensagem não
// é do cliente" (409) logo após as fotos. Exceção ESTREITA: só este
// texto exato, só se as 4 mensagens imediatamente anteriores forem as
// fotos internas do Patek primeira linha (4 cores, enviadas pelo
// agente, há até 10 min). Não abre texto livre: qualquer outro texto,
// foto faltando/repetida, foto de fora do registro interno ou sequência
// velha continua 409. Janela 24h, pendente e idempotência intactos.
export const WATCH_SECOND_LINE_NOTICE = 'Agora só tem Patek. Também tem segunda linha, tá sem foto, é quase idêntico: 179,90 nas cores azul, branco e verde.';
const WATCH_FIRST_LINE_COLORS = ['preto', 'azul', 'branco', 'verde'];
export function watchSecondLineNoticeAllowed({ text = '', rows = [], nowMs = Date.now() } = {}) {
  if (String(text).trim() !== WATCH_SECOND_LINE_NOTICE) return false;
  const photos = (rows || []).slice(0, 4);
  if (photos.length < 4) return false;
  const colors = new Set();
  for (const row of photos) {
    if (row?.direction !== 'outbound' || row?.sender !== 'agent' || row?.message_type !== 'image') return false;
    if (row?.delivery_status && row.delivery_status !== 'sent') return false;
    const at = Date.parse(row?.message_at || '');
    if (!Number.isFinite(at) || nowMs - at < 0 || nowMs - at > FOLLOW_UP_MS) return false;
    const content = String(row?.content || '');
    const color = WATCH_FIRST_LINE_COLORS.find((c) =>
      content.includes(`interno/relogios/patek-primeira-${c}.jpg`)
      && content.includes(`Relógio Patek Philippe primeira linha ${c} — 249,90`));
    if (!color || colors.has(color)) return false;
    colors.add(color);
  }
  return colors.size === 4;
}
const FOLLOW_UP_SILENCE_MS = 2 * 60 * 60 * 1000; // follow-up de quem sumiu: silêncio mínimo desde a última mensagem da loja
const TEST_PHONES = new Set(['5534998827471', '5534997944272']); // Números de teste (Vitoria e Lucas): o agente responde na hora, sem esperar 15 min.
const MAX_TEXT_LEN = 1000;
const MAX_IMAGE_URL_LEN = 2000;

function brtMinutes(date) {
  // America/Sao_Paulo é UTC-3 o ano todo (sem horário de verão desde 2019).
  return (date.getUTCHours() * 60 + date.getUTCMinutes() - 180 + 1440) % 1440;
}

function isOvernight(date) {
  const mins = brtMinutes(date);
  return mins >= 21 * 60 + 30 || mins < 8 * 60;
}

function isReactionOnly(text) {
  // Trava de reação (2026-12-09, pedido da Vitoria): mensagem que é só
  // reação (risada, só emoji, "ok", "valeu") não precisa de resposta —
  // responder seria reengajar um fio já encerrado (risco de loop de
  // boa-noite). Mensagem sem texto (áudio, foto, vídeo) NÃO é reação:
  // o agente precisa avisar que não conseguiu ouvir/ver e pedir por
  // escrito. "Boa noite"/"tchau" NÃO entram aqui (podem ser saudação);
  // esse caso continua no prompt do worker.
  if (text == null) return false;
  const t = String(text).trim().toLowerCase();
  if (!t) return false;
  const withoutEmoji = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '');
  const stripped = withoutEmoji.replace(/[\s.,!?:;'"()\-_]+/g, '');
  if (!stripped) return true;
  // Só símbolo/emoji (sem letra nem número): reação.
  if (!/[a-z0-9à-ú]/i.test(stripped)) return true;
  // Risadas: kkk, haha, hehe, rs, rsrs.
  if (/^(k{2,}|ha(ha)*|he(he)*|rs(rs)*|h{2,})$/.test(stripped)) return true;
  // Agradecimento/confirmação curta (a mensagem inteira).
  if (['ok', 'okay', 'beleza', 'blz', 'valeu', 'vlw', 'certo', 'entendi', 'obrigado', 'obrigada', 'brigado', 'brigada', 'show', 'top', 'joia'].includes(stripped)) return true;
  return false;
}

async function handlePending(res) {
  try {
    const { url, serviceRoleKey } = getServerSupabaseConfig();
    if (!url || !serviceRoleKey) return sendJson(res, 503, { pending: false, error: 'CRM not configured.' });
    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const { data } = await crmStoreRequest(url, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'contact_id,direction,message_at,sender,content,referral',
        message_at: `gte.${since}`,
        order: 'message_at.desc',
        limit: 500,
      },
    });
    const now = new Date();
    const overnight = isOvernight(now);
    const latestByContact = new Map();
    // Quem enviou a última mensagem de saída de cada conversa (o agente
    // marca sender='agent'; a humana não). Se o agente já estava
    // atendendo a conversa, ele continua sem esperar os 15 min.
    const lastOutboundSenderByContact = new Map();
    const lastOutboundAtByContact = new Map();
    const referralByContact = new Set();
    for (const row of data || []) {
      if (row.direction === 'inbound' && row.referral) referralByContact.add(row.contact_id);
      if (!latestByContact.has(row.contact_id)) latestByContact.set(row.contact_id, row);
      if (row.direction === 'outbound' && !lastOutboundSenderByContact.has(row.contact_id)) {
        lastOutboundSenderByContact.set(row.contact_id, row.sender || null);
        lastOutboundAtByContact.set(row.contact_id, Date.parse(row.message_at));
      }
    }
    // Telefones dos contatos com última mensagem inbound, para o número
    // de teste da Vitoria não esperar os 15 min (uma única query).
    const inboundIds = [...latestByContact.values()]
      .filter((row) => row.direction === 'inbound')
      .map((row) => row.contact_id);
    const phoneByContact = new Map();
    if (inboundIds.length > 0) {
      const { data: contacts } = await crmStoreRequest(url, serviceRoleKey, 'whatsapp_crm_contacts', {
        params: {
          select: 'id,phone_digits',
          id: `in.(${inboundIds.join(',')})`,
          limit: 100,
        },
      });
      for (const c of contacts || []) phoneByContact.set(c.id, c.phone_digits);
    }
    let count = 0;
    let oldestWaitMin = 0;
    for (const row of latestByContact.values()) {
      if (row.direction !== 'inbound') continue;
      // Trava de reação: só risada/emoji/"ok" não acorda o agente.
      if (isReactionOnly(row.content)) continue;
      const at = Date.parse(row.message_at);
      if (!Number.isFinite(at)) continue;
      const ageMs = now.getTime() - at;
      if (ageMs < 0 || ageMs > WINDOW_MS) continue;
      const isTest = TEST_PHONES.has(phoneByContact.get(row.contact_id));
      // Se o agente já começou a atender essa conversa (a última saída
      // foi dele), ele continua na hora, sem esperar 15 min — a espera
      // só existe para dar chance à humana de atender primeiro.
      const agentOwned = lastOutboundSenderByContact.get(row.contact_id) === 'agent';
      const isReferral = referralByContact.has(row.contact_id);
      // Equipe conduzindo: última saída foi humana (sender != 'agent') até
      // 30 min antes desta mensagem do cliente — agente fica fora.
      const lastOutboundAt = lastOutboundAtByContact.get(row.contact_id);
      const teamConducting = !agentOwned
        && lastOutboundSenderByContact.has(row.contact_id)
        && Number.isFinite(lastOutboundAt)
        && at - lastOutboundAt >= 0
        && at - lastOutboundAt <= TEAM_CONDUCTING_GAP_MS;
      const hasOutbound = lastOutboundSenderByContact.has(row.contact_id);
      const due = pendingDue({ ageMs, overnight, isTest, agentOwned, isReferral, content: row.content, teamConducting, hasOutbound });
      if (!due) continue;
      count += 1;
      oldestWaitMin = Math.max(oldestWaitMin, Math.floor(ageMs / 60000));
    }
    return sendJson(res, 200, { pending: count > 0, count, oldest_wait_minutes: oldestWaitMin, overnight });
  } catch (error) {
    console.error('[whatsapp-agent-pending] failed', error);
    return sendJson(res, 500, { pending: false, error: 'Não foi possível verificar conversas pendentes.' });
  }
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEDIA_ID_RE = /^[0-9]{1,30}$/;
const MAX_MEDIA_BYTES = 4 * 1024 * 1024; // Teto do proxy de mídia (resposta da função serverless).

// Mídia (2026-12-10): baixa uma mídia que o cliente já mandou, via Cloud
// API oficial, como já está configurada. O token da Meta fica no servidor
// (nunca sai daqui): a rota devolve só os bytes. Autentica com o mesmo
// segredo compartilhado do envio. Não muda nenhuma configuração da Meta,
// não envia nada, não enfraquece nenhuma trava — é só leitura da mídia
// que o cliente mandou, para o agente poder ver a foto / ouvir o áudio
// em vez de dizer que não viu. Teto de 4 MB (foto de WhatsApp e áudio
// de voz ficam bem abaixo disso); acima disso, cai no comportamento
// atual (pedir por escrito) sem quebrar o atendimento.
async function handleMediaDownload(req, res) {
  if ((req.headers['x-webhook-secret'] || '') !== agentSecret()) {
    return sendJson(res, 401, { error: 'Unauthorized.' });
  }
  const query = Object.fromEntries(new URL(req.url || '/', 'https://localhost').searchParams.entries());
  const mediaId = String(query.media || '').trim();
  if (!MEDIA_ID_RE.test(mediaId)) return sendJson(res, 400, { error: 'media inválido.' });
  try {
    const connection = await loadConnectedWhatsApp();
    const meta = await graphRequest(connection, `/${mediaId}`, { method: 'GET' });
    const url = String(meta?.url || '');
    const mimeType = String(meta?.mime_type || 'application/octet-stream').slice(0, 100);
    const fileSize = Number(meta?.file_size || 0);
    if (!/^https:\/\//.test(url)) return sendJson(res, 502, { error: 'A Meta não devolveu a URL da mídia.' });
    if (fileSize > MAX_MEDIA_BYTES) return sendJson(res, 413, { error: 'Mídia maior que o limite do proxy (4 MB).' });
    const mediaRes = await fetch(url, {
      headers: { Authorization: `Bearer ${connection.accessToken}` },
      cache: 'no-store',
    });
    if (!mediaRes.ok) return sendJson(res, 502, { error: 'Não foi possível baixar a mídia na Meta.' });
    const buf = Buffer.from(await mediaRes.arrayBuffer());
    if (buf.length > MAX_MEDIA_BYTES) return sendJson(res, 413, { error: 'Mídia maior que o limite do proxy (4 MB).' });
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).send(buf);
  } catch (error) {
    console.error('[whatsapp-media] failed', error);
    return sendJson(res, error?.status || 500, { error: error?.message || 'Não foi possível baixar a mídia.' });
  }
}

// Mídia (2026-12-10): grava a análise de uma mídia no conteúdo da
// mensagem no CRM, para o worker do agente ler junto com a conversa.
// Só anexa (nunca apaga o conteúdo original), só mensagem inbound de
// imagem/áudio, só uma vez por mensagem (idempotente: se já tem
// '[análise:', devolve ok sem duplicar). O texto da análise é o que o
// pré-processamento apurou (transcrição do áudio ou caminho do arquivo
// da foto); nunca inventa o que está na mídia — se a análise não for
// confiável, o pré-processamento não grava nada e cai no comportamento
// atual. Não expõe dado de um cliente para outro: a análise fica só na
// mensagem daquele contato.
async function handleMediaAnalysis(res, body) {
  const metaMessageId = String(body.meta_message_id || '').trim();
  const analysis = String(body.analysis || '').trim();
  if (!metaMessageId.startsWith('wamid.') || metaMessageId.length > 255) {
    return sendJson(res, 400, { error: 'meta_message_id inválido.' });
  }
  if (!analysis || analysis.length > 1500) {
    return sendJson(res, 400, { error: 'analysis obrigatório, até 1500 caracteres.' });
  }
  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) return sendJson(res, 503, { error: 'Agent send is not configured on the server.' });
  const baseUrl = url.replace(/\/$/, '');
  try {
    const { data: rows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'id,content,message_type,direction',
        meta_message_id: `eq.${metaMessageId}`,
        limit: 1,
      },
    });
    const row = rows?.[0];
    if (!row) return sendJson(res, 404, { error: 'Mensagem não encontrada no CRM.' });
    if (row.direction !== 'inbound' || !['image', 'audio'].includes(row.message_type)) {
      return sendJson(res, 409, { error: 'Só mensagem inbound de imagem/áudio recebe análise.' });
    }
    const current = String(row.content || '');
    if (current.includes('[análise:')) return sendJson(res, 200, { ok: true, duplicate: true });
    const next = `${current}\n[análise: ${analysis}]`.slice(0, 10000);
    const { data: updated } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      method: 'PATCH',
      params: { meta_message_id: `eq.${metaMessageId}`, select: 'id,meta_message_id' },
      body: { content: next },
      prefer: 'return=representation',
    });
    if (!updated?.[0]) return sendJson(res, 500, { error: 'Não foi possível gravar a análise.' });
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    console.error('[whatsapp-media-analysis] failed', error);
    return sendJson(res, error?.status || 500, { error: error?.message || 'Não foi possível gravar a análise.' });
  }
}

function agentSecret() {
  // Mesmo segredo da webhook-meta. Ele já circula no código do site
  // (src/lib/capi.js), então o fallback mantém o mesmo nível de sigilo
  // atual; o ideal é configurar META_WEBHOOK_SECRET no Vercel.
  return process.env.META_WEBHOOK_SECRET || 'METODOFLUXO';
}

function metaMessageId(payload) {
  const id = payload?.messages?.[0]?.id;
  return typeof id === 'string' && id.length <= 255 ? id : '';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method === 'GET') {
    // Mídia: ?media=<id> baixa a mídia que o cliente mandou (proxy).
    const query = Object.fromEntries(new URL(req.url || '/', 'https://localhost').searchParams.entries());
    if (query.media) return handleMediaDownload(req, res);
    return handlePending(res);
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
  if ((req.headers['x-webhook-secret'] || '') !== agentSecret()) {
    return sendJson(res, 401, { error: 'Unauthorized.' });
  }

  const { url, serviceRoleKey } = getServerSupabaseConfig();
  if (!url || !serviceRoleKey) return sendJson(res, 503, { error: 'Agent send is not configured on the server.' });

  const body = req.body || {};
  // Mídia: grava a análise (transcrição / caminho da foto) no CRM.
  if (body.action === 'media-analysis') return handleMediaAnalysis(res, body);
  const requestId = String(body.request_id || '').trim();
  if (!UUID_RE.test(requestId)) return sendJson(res, 400, { error: 'request_id (UUID) é obrigatório.' });
  const phone = normalizedPhone(body.phone);
  if (!phone) return sendJson(res, 400, { error: 'Telefone inválido.' });
  const imageUrl = String(body.image_url || '').trim();
  const caption = safeText(body.caption || '', MAX_TEXT_LEN).trim();
  const text = safeText(body.text || '', MAX_TEXT_LEN).trim();
  if (imageUrl) {
    if (!/^https?:\/\/\S+$/.test(imageUrl) || imageUrl.length > MAX_IMAGE_URL_LEN) {
      return sendJson(res, 400, { error: 'image_url inválida (precisa ser uma URL http(s) pública).' });
    }
  } else if (!text || text.length > MAX_TEXT_LEN) {
    return sendJson(res, 400, { error: `Texto obrigatório, até ${MAX_TEXT_LEN} caracteres.` });
  }

  const baseUrl = url.replace(/\/$/, '');
  try {
    const connection = await loadConnectedWhatsApp();

    // Contato precisa existir e ter mensagem recente do cliente (janela 24h).
    const contact = await getContactByPhone(baseUrl, serviceRoleKey, phone);
    if (!contact) return sendJson(res, 409, { error: 'Contato não encontrado no CRM.' });
    const { data: lastRows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'direction,message_at,sender,message_type,content,delivery_status',
        contact_id: `eq.${contact.id}`,
        order: 'message_at.desc',
        limit: 8,
      },
    });
    const { data: lastInboundRows } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'message_at',
        contact_id: `eq.${contact.id}`,
        direction: 'eq.inbound',
        order: 'message_at.desc',
        limit: 1,
      },
    });
    const last = lastRows?.[0];
    const lastInboundAt = Date.parse(lastInboundRows?.[0]?.message_at || '');
    if (!Number.isFinite(lastInboundAt) || Date.now() - lastInboundAt > WINDOW_MS) {
      return sendJson(res, 409, { error: 'A janela de atendimento de 24 horas está fechada. Use um template aprovado pela Meta.' });
    }
    if (body.rescue === true) {
      // Resgate aprovado pela Vitoria (2026-12-17): corrigir erro do agente
      // dentro da janela de 24h, sem esperar 2h de silencio do follow-up.
      // Travas: janela aberta (acima), ultima mensagem da loja e silencio
      // minimo de 5 min pra nao duplicar envio.
      const lastAt = Date.parse(last?.message_at || '');
      const complement = imageUrl && Number.isFinite(lastAt) && Date.now() - lastAt <= FOLLOW_UP_MS;
      if (!last || last.direction !== 'outbound' || !Number.isFinite(lastAt) || (!complement && Date.now() - lastAt < 5 * 60 * 1000)) {
        return sendJson(res, 409, { error: 'Resgate bloqueado: precisa de ultima mensagem da loja ha pelo menos 5 min, dentro da janela de 24h.' });
      }
    } else if (imageUrl) {
      // Foto: responde à pergunta do cliente, ou complementa uma resposta
      // do agente enviada há poucos minutos (ex.: texto + foto do produto).
      const lastAt = Date.parse(last?.message_at || '');
      const lastIsFollowUp = last?.direction === 'outbound' && Number.isFinite(lastAt) && Date.now() - lastAt <= FOLLOW_UP_MS;
      if (!last || (last.direction !== 'inbound' && !lastIsFollowUp)) {
        return sendJson(res, 409, { error: 'A última mensagem não é do cliente; nada a responder.' });
      }
    } else if (body.follow_up === true) {
      // Follow-up de quem sumiu: última mensagem é da loja e o cliente
      // calou há pelo menos 2h, ainda dentro da janela de 24h (trava 1
      // acima). Se o cliente voltou (última inbound), não é follow-up.
      const lastAt = Date.parse(last?.message_at || '');
      if (!last || last.direction !== 'outbound' || !Number.isFinite(lastAt) || Date.now() - lastAt < FOLLOW_UP_SILENCE_MS) {
        return sendJson(res, 409, { error: 'Follow-up bloqueado: precisa de silêncio de pelo menos 2h desde a última mensagem da loja, dentro da janela de 24h.' });
      }
    } else if (last?.direction === 'outbound' && (body.watch_second_line_notice === true || text === WATCH_SECOND_LINE_NOTICE)) {
      // Aviso exato da segunda linha imediatamente após as 4 fotos do
      // Patek na mesma rodada (prova no CRM, não na flag de quem chama).
      // Se o cliente já respondeu, a sequência não é mais imediata e o
      // aviso segue a regra normal de última inbound — aqui só libera
      // com as 4 fotos coladas antes.
      if (!watchSecondLineNoticeAllowed({ text, rows: lastRows || [] })) {
        return sendJson(res, 409, { error: 'Aviso de segunda linha bloqueado: só o texto exato imediatamente após as 4 fotos internas do Patek primeira linha enviadas pelo agente há até 10 min.' });
      }
    } else if (!last || last.direction !== 'inbound') {
      return sendJson(res, 409, { error: 'A última mensagem não é do cliente; nada a responder.' });
    }

    // Trava 3: envio pendente recente para este contato.
    const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: uncertain } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: {
        select: 'id,delivery_status,message_at',
        contact_id: `eq.${contact.id}`,
        direction: 'eq.outbound',
        delivery_status: 'in.(pending,unknown)',
        message_at: `gte.${cutoff}`,
        order: 'message_at.desc',
        limit: 1,
      },
    });
    if (uncertain?.[0]) {
      return sendJson(res, 409, { error: 'Há um envio recente sem confirmação para este contato. Aguarde alguns minutos.' });
    }


    // Idempotência: mesma request_id não envia duas vezes.
    const { data: existing } = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      params: { select: 'id,delivery_status', idempotency_key: `eq.${requestId}`, limit: 1 },
    });
    if (existing?.[0]) return sendJson(res, 200, { ok: true, duplicate: true, message: existing[0] });

    const pending = await crmStoreRequest(baseUrl, serviceRoleKey, 'whatsapp_crm_messages', {
      method: 'POST',
      params: { select: 'id,delivery_status,idempotency_key' },
      body: {
        contact_id: contact.id,
        idempotency_key: requestId,
        direction: 'outbound',
        sender: 'agent',
        message_type: imageUrl ? 'image' : 'text',
        content: buildOutboundContent({ imageUrl, caption, text }),
        message_at: new Date().toISOString(),
        phone_number_id: connection.phoneNumberId,
        delivery_status: 'pending',
      },
      prefer: 'return=representation',
    });
    const message = pending.data?.[0];
    if (!message?.id) throw new Error('Não foi possível registrar a mensagem antes do envio.');

    try {
      const result = imageUrl
        ? await sendWhatsAppImage(connection, { to: phone, imageUrl, caption })
        : await sendWhatsAppText(connection, { to: phone, text });
      const wamid = metaMessageId(result);
      if (!wamid) {
        await updateMessage(baseUrl, serviceRoleKey, requestId, {
          delivery_status: 'unknown',
          delivery_status_at: new Date().toISOString(),
          error_detail: 'A Meta não retornou o identificador de mensagem; o resultado do envio é incerto.',
        });
        return sendJson(res, 502, { error: 'A Meta não confirmou o identificador da mensagem.', delivery_status: 'unknown' });
      }
      const linked = await linkMetaMessageId(baseUrl, serviceRoleKey, requestId, wamid);
      if (!linked) throw new Error('A Meta aceitou a mensagem, mas não foi possível associar o identificador ao CRM.');
      const saved = await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'sent',
        delivery_status_at: new Date().toISOString(),
      });
      if (!saved) throw new Error('A Meta aceitou, mas não foi possível confirmar o registro do envio no CRM.');
      return sendJson(res, 200, { ok: true, message: saved });
    } catch (error) {
      if (error instanceof WhatsAppCloudError) {
        await updateMessage(baseUrl, serviceRoleKey, requestId, {
          delivery_status: 'failed',
          delivery_status_at: new Date().toISOString(),
          error_code: error.code,
          error_detail: error.message,
        }).catch(() => null);
        return sendJson(res, error.status, { error: `A mensagem não foi confirmada pela Meta: ${error.message}`, delivery_status: 'failed' });
      }
      await updateMessage(baseUrl, serviceRoleKey, requestId, {
        delivery_status: 'unknown',
        delivery_status_at: new Date().toISOString(),
        error_detail: String(error?.message || error),
      }).catch(() => null);
      throw error;
    }
  } catch (error) {
    console.error('[whatsapp-agent-send] failed', error);
    return sendJson(res, error?.status || 500, { error: error?.message || 'Não foi possível concluir o envio.' });
  }
}
