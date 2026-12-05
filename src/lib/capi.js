// =====================================================================
// FLUXO OUTLET — Disparo CAPI (cliente)
// Chama a Edge Function `webhook-meta` no Supabase com o segredo compartilhado.
// Fire-and-forget: nunca lança / nunca bloqueia o fluxo de venda.
// =====================================================================
import { supabase } from "./supabaseClient";

// Gera um event_id para dedup Pixel↔CAPI (UUID quando disponível).
export const createMetaEventId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `evt_${Date.now()}_${Math.random().toString(16).slice(2)}`;
};

// Senha compartilhada com a Edge Function (header x-webhook-secret).
const WEBHOOK_SECRET = import.meta.env.VITE_META_WEBHOOK_SECRET || "METODOFLUXO";

// Normaliza telefone BR para formato E.164 sem o "+": garante prefixo 55.
function normalizePhoneBR(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  // Se já começa com 55 e tem 12-13 dígitos, mantém.
  if (digits.startsWith("55") && digits.length >= 12) return digits;
  // 10 ou 11 dígitos (DDD + número) → prefixa 55.
  if (digits.length === 10 || digits.length === 11) return "55" + digits;
  return digits;
}

/**
 * Dispara um evento para a Meta via Edge Function.
 * Não lança erros — apenas loga no console.
 */
async function dispatchCAPI(
  eventName,
  {
    phone,
    value,
    name,
    currency = "BRL",
    event_id,
    fbp,
    fbc,
    event_source_url,
    user_agent,
    content_ids,
    contents,
    content_type,
  } = {},
) {
  try {
    const payload = {
      event_name: eventName,
      phone: normalizePhoneBR(phone),
      name: String(name || "").trim(),
      value: Number(value || 0),
      currency,
    };
    if (event_id) payload.event_id = event_id;
    // EMQ: parâmetros do CLIENTE capturados no checkout (do pedido). Melhoram o
    // match do Purchase. Só anexa o que existir (venda manual/WhatsApp pode não ter).
    if (fbp) payload.fbp = fbp;
    if (fbc) payload.fbc = fbc;
    if (event_source_url) payload.event_source_url = event_source_url;
    if (user_agent) payload.user_agent = user_agent;
    // CATÁLOGO: content_ids inclui grupo/SKU e variante; contents aponta para o
    // item/tamanho vendido. Quando os IDs misturam grupos e itens, omite-se
    // content_type para a Meta corresponder ambos os tipos. webhook-meta repassa.
    const custom_data = {};
    if (Array.isArray(content_ids) && content_ids.length > 0) custom_data.content_ids = content_ids;
    if (Array.isArray(contents) && contents.length > 0) custom_data.contents = contents;
    if (content_type) custom_data.content_type = content_type;
    if (Object.keys(custom_data).length > 0) {
      payload.custom_data = custom_data;
    }

    const headers = {
      "x-webhook-secret": WEBHOOK_SECRET,
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
    };

    const { error } = await supabase.functions.invoke("webhook-meta", {
      body: payload,
      headers,
    });

    if (error) {
      console.warn(`[capi] webhook-meta retornou erro (${eventName}):`, error.message || error);
      return { ok: false, error: String(error.message || error) };
    }
    return { ok: true };
  } catch (err) {
    console.warn(`[capi] falha ao chamar webhook-meta (${eventName}):`, err?.message || err);
    return { ok: false, error: String(err?.message || err) };
  }
}

/**
 * Dispara o evento Purchase para a Meta via Edge Function.
 * event_id é OBRIGATÓRIO (dedup Pixel↔CAPI + idempotência). Sem ele, NÃO envia.
 */
export async function dispatchCAPIPurchase({
  phone,
  value,
  name,
  event_id,
  fbp,
  fbc,
  event_source_url,
  user_agent,
  content_ids,
  contents,
  content_type,
} = {}) {
  if (!event_id) {
    console.warn("[capi] Purchase sem event_id — NÃO enviado (dedup obrigatório).");
    return { ok: false, error: "event_id is required for Purchase" };
  }
  return dispatchCAPI("Purchase", {
    phone,
    value,
    name,
    event_id,
    fbp,
    fbc,
    event_source_url,
    user_agent,
    content_ids,
    contents,
    content_type,
  });
}

/**
 * Dispara o evento Refund para a Meta via Edge Function.
 */
export async function dispatchCAPIRefund({ phone, value, name, event_id } = {}) {
  return dispatchCAPI("Refund", { phone, value, name, event_id });
}
