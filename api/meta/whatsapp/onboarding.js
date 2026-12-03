import { createCipheriv, randomBytes } from "node:crypto";

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v25.0";
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function json(res, status, body) {
  res.status(status).setHeader("Content-Type", "application/json; charset=utf-8").send(body);
}

function validMetaId(value) {
  return /^\d{5,32}$/.test(String(value || ""));
}

const DIRECT_WABA_ID = "469734826223192";
const DIRECT_PHONE_NUMBER_ID = "483242694878385";
const DIRECT_PHONE_DIGITS = "553484148067";

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "");
}

async function graphRequest(path, accessToken, method = "GET") {
  const response = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}${path}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

function appIsSubscribed(payload, appId) {
  return (
    Array.isArray(payload?.data) &&
    payload.data.some((entry) => {
      const subscribedApp = entry?.whatsapp_business_api_data || entry;
      return String(subscribedApp?.id || subscribedApp?.app_id || "") === String(appId);
    })
  );
}

function encryptAccessToken(token) {
  const keyValue = process.env.META_TOKEN_ENCRYPTION_KEY || "";
  const key = Buffer.from(keyValue, "base64");
  if (key.length !== 32) throw new Error("META_TOKEN_ENCRYPTION_KEY is invalid");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

async function getAuthenticatedUser(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ") || !SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: auth },
  });
  return response.ok ? response.json() : null;
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    try {
      const user = await getAuthenticatedUser(req);
      if (!user || user.id !== process.env.META_ADMIN_USER_ID)
        return json(res, 401, { error: "Unauthorized" });

      const appId = String(process.env.META_APP_ID || "");
      if (!validMetaId(appId))
        return json(res, 503, { error: "Onboarding is not configured on the server." });

      return json(res, 200, { app_id: appId });
    } catch (error) {
      console.error("[whatsapp-onboarding] app ID lookup failed", {
        message: error instanceof Error ? error.message : "unknown",
      });
      return json(res, 500, { error: "Could not load the Meta app configuration." });
    }
  }

  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const required = [
    "META_APP_ID",
    "META_APP_SECRET",
    "META_BUSINESS_ID",
    "META_ADMIN_USER_ID",
    "META_TOKEN_ENCRYPTION_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
  ];
  if (required.some((name) => !process.env[name])) {
    console.error("[whatsapp-onboarding] missing required server configuration");
    return json(res, 503, { error: "Onboarding is not configured on the server." });
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user || user.id !== process.env.META_ADMIN_USER_ID)
      return json(res, 401, { error: "Unauthorized" });

    const {
      code,
      system_user_access_token: systemUserToken,
      waba_id: wabaId,
      phone_number_id: phoneNumberId,
    } = req.body || {};
    const directSystemUser = typeof systemUserToken === "string";
    const hasPhoneNumberId =
      phoneNumberId !== undefined && phoneNumberId !== null && phoneNumberId !== "";
    if (
      !validMetaId(wabaId) ||
      (hasPhoneNumberId && (typeof phoneNumberId !== "string" || !validMetaId(phoneNumberId)))
    ) {
      return json(res, 400, { error: "Invalid onboarding payload." });
    }

    let accessToken = "";
    if (directSystemUser) {
      if (
        systemUserToken.length < 50 ||
        systemUserToken.length > 4096 ||
        wabaId !== DIRECT_WABA_ID ||
        phoneNumberId !== DIRECT_PHONE_NUMBER_ID
      ) {
        return json(res, 400, {
          error: "Token ou ativo WhatsApp inválido para a conexão autorizada.",
        });
      }
      accessToken = systemUserToken;
    } else {
      if (typeof code !== "string" || code.length < 8 || code.length > 4096) {
        return json(res, 400, { error: "Invalid onboarding payload." });
      }
      const tokenUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`);
      tokenUrl.searchParams.set("client_id", process.env.META_APP_ID);
      tokenUrl.searchParams.set("client_secret", process.env.META_APP_SECRET);
      tokenUrl.searchParams.set("code", code);
      const tokenResponse = await fetch(tokenUrl, { headers: { Accept: "application/json" } });
      const tokenPayload = await tokenResponse.json().catch(() => ({}));
      accessToken = typeof tokenPayload.access_token === "string" ? tokenPayload.access_token : "";
      if (!tokenResponse.ok || !accessToken) {
        console.warn("[whatsapp-onboarding] Meta token exchange failed", {
          status: tokenResponse.status,
        });
        return json(res, 502, { error: "Meta did not authorize the connection." });
      }
    }

    const phoneNumbersUrl = new URL(
      `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId}/phone_numbers`,
    );
    phoneNumbersUrl.searchParams.set("fields", "id,display_phone_number");
    phoneNumbersUrl.searchParams.set("limit", "100");
    const phoneNumbersResponse = await fetch(phoneNumbersUrl, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
    const phoneNumbersPayload = await phoneNumbersResponse.json().catch(() => ({}));
    if (!phoneNumbersResponse.ok) {
      console.warn("[whatsapp-onboarding] phone number lookup failed", {
        status: phoneNumbersResponse.status,
      });
      return json(res, 502, {
        error: "A Meta não confirmou o WABA e o número. Nenhuma conexão foi salva.",
      });
    }

    const phoneNumbers = Array.isArray(phoneNumbersPayload.data) ? phoneNumbersPayload.data : [];
    if (!hasPhoneNumberId && phoneNumbers.length !== 1) {
      return json(res, 409, {
        error:
          phoneNumbers.length === 0
            ? "A Meta não retornou um número WhatsApp para essa conta. Nenhuma conexão foi salva."
            : "A Meta retornou vários números. Nenhum foi selecionado para evitar conectar o número errado.",
      });
    }
    const selectedPhone = phoneNumbers.find(
      (phone) => String(phone?.id || "") === String(phoneNumberId || ""),
    );
    const resolvedPhoneNumberId = hasPhoneNumberId
      ? phoneNumberId
      : String(phoneNumbers[0]?.id || "");
    if (
      !validMetaId(resolvedPhoneNumberId) ||
      !phoneNumbers.some((phone) => String(phone?.id || "") === resolvedPhoneNumberId) ||
      (directSystemUser &&
        (!selectedPhone ||
          normalizePhone(selectedPhone.display_phone_number) !== DIRECT_PHONE_DIGITS))
    ) {
      return json(res, 409, {
        error:
          "A Meta não confirmou que o número autorizado pertence a essa conta. Nenhuma conexão foi salva.",
      });
    }

    const phoneState = await graphRequest(
      `/${resolvedPhoneNumberId}?fields=id,display_phone_number,status,platform_type,host_platform,is_on_biz_app`,
      accessToken,
    );
    if (!phoneState.response.ok || String(phoneState.payload?.id || "") !== resolvedPhoneNumberId) {
      return json(res, 502, {
        error: "A Meta não confirmou o estado do número. Nenhuma inscrição ou conexão foi salva.",
      });
    }
    if (
      directSystemUser &&
      (normalizePhone(phoneState.payload?.display_phone_number) !== DIRECT_PHONE_DIGITS ||
        phoneState.payload?.status !== "CONNECTED" ||
        phoneState.payload?.platform_type !== "CLOUD_API" ||
        phoneState.payload?.is_on_biz_app !== true)
    ) {
      return json(res, 409, {
        error:
          "A Meta não confirmou que este número está ativo na Cloud API e no WhatsApp Business App. Não registrei nem migrei o número, não inscrevi o webhook e não salvei a conexão.",
      });
    }

    const beforeSubscribe = await graphRequest(`/${wabaId}/subscribed_apps`, accessToken);
    let subscribed =
      beforeSubscribe.response.ok &&
      appIsSubscribed(beforeSubscribe.payload, process.env.META_APP_ID);
    if (!subscribed) {
      const subscribe = await graphRequest(`/${wabaId}/subscribed_apps`, accessToken, "POST");
      if (!subscribe.response.ok || subscribe.payload.success === false) {
        console.warn("[whatsapp-onboarding] WABA subscription failed", {
          status: subscribe.response.status,
        });
      } else {
        const afterSubscribe = await graphRequest(`/${wabaId}/subscribed_apps`, accessToken);
        subscribed =
          afterSubscribe.response.ok &&
          appIsSubscribed(afterSubscribe.payload, process.env.META_APP_ID);
      }
    }
    if (!subscribed) {
      console.warn("[whatsapp-onboarding] WABA subscription failed", {
        status: beforeSubscribe.response.status,
      });
      return json(res, 502, {
        error:
          "A Meta não confirmou a inscrição do app no webhook do WABA. Nenhuma conexão foi salva; não envie mensagens.",
      });
    }

    const encrypted = encryptAccessToken(accessToken);
    const connection = {
      business_id: process.env.META_BUSINESS_ID,
      waba_id: String(wabaId),
      phone_number_id: resolvedPhoneNumberId,
      meta_app_id: process.env.META_APP_ID,
      status: "connected",
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      access_token_ciphertext: encrypted.ciphertext,
      access_token_iv: encrypted.iv,
      access_token_tag: encrypted.tag,
    };
    const saveResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/whatsapp_meta_connections?on_conflict=business_id,waba_id,phone_number_id`,
      {
        method: "POST",
        headers: {
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(connection),
      },
    );
    if (!saveResponse.ok) {
      console.error("[whatsapp-onboarding] unable to persist connection", {
        status: saveResponse.status,
      });
      return json(res, 500, { error: "Could not save the connection." });
    }

    return json(res, 200, {
      ok: true,
      status: "connected",
      webhook_subscribed: true,
      waba_id: String(wabaId),
      phone_number_id: resolvedPhoneNumberId,
      platform_type: phoneState.payload?.platform_type || null,
      host_platform: phoneState.payload?.host_platform || null,
      is_on_biz_app: phoneState.payload?.is_on_biz_app === true,
      phone_status: phoneState.payload?.status || null,
    });
  } catch (error) {
    console.error("[whatsapp-onboarding] unexpected failure", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return json(res, 500, { error: "Unexpected server error." });
  }
}
