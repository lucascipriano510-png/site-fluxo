// =====================================================================
// FLUXO OUTLET — Conta do site (telefone + senha)
// Fala com a edge function site-account. A senha NUNCA passa por aqui em
// texto além do POST (o hash acontece no servidor); o que fica no
// navegador é só o token de sessão assinado (90 dias).
// =====================================================================
import { supabase } from './supabaseClient';

const SESSION_KEY = '@fluxo-outlet:session';

const callAccount = async (body) => {
  const { data, error } = await supabase.functions.invoke('site-account', { body });
  if (error) {
    // supabase-js embrulha respostas não-2xx: o motivo real está no corpo
    let msg = 'Erro de conexão. Tenta de novo em instantes.';
    let code = null;
    let extra = {};
    try {
      const j = await error.context?.json();
      if (j?.error) msg = j.error;
      // Erros de máquina (verification_not_configured, window_closed...)
      // vêm em `code` ou no próprio `error` em snake_case.
      code = j?.code || (/^[a-z_]+$/.test(String(j?.error || '')) ? j.error : null);
      extra = j || {};
    } catch {}
    const e = new Error(msg);
    e.status = error.context?.status;
    e.code = code;
    e.retry_after_seconds = extra.retry_after_seconds ?? null;
    e.attempts_left = extra.attempts_left ?? null;
    e.template_required = extra.template_required ?? false;
    throw e;
  }
  return data;
};

export const getSessionToken = () => {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')?.token || null; } catch { return null; }
};

export const saveSession = (token) => {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ token })); } catch {}
};

export const clearSession = () => {
  try { localStorage.removeItem(SESSION_KEY); } catch {}
};

export const registerAccount = ({ phone, name, password }) =>
  callAccount({ action: 'register', phone, name, password });

export const loginAccount = ({ phone, password }) =>
  callAccount({ action: 'login', phone, password });

export const recoverAccount = ({ phone, recovery, newPassword }) =>
  callAccount({ action: 'recover', phone, recovery, newPassword });

export const fetchAccountOrders = (token) =>
  callAccount({ action: 'orders', token });

export const fetchAccountProfile = (token) =>
  callAccount({ action: 'me', token });

// Confirmação de número: a LOJA envia código de 6 dígitos pro WhatsApp
// do cliente e ele DIGITA no site. verify_start nunca devolve o código
// ao navegador — só { sent, expires_at } ou erro honesto
// (window_closed fora da janela de 24h da Meta, cooldown, rate-limit).
export const startPhoneVerification = (token) =>
  callAccount({ action: 'verify_start', token });

export const confirmPhoneVerification = (token, code) =>
  callAccount({ action: 'verify_confirm', token, code });

// Confirmação manual por link (ponte até o template da Meta aprovar):
// fora da janela de 24h a loja não manda código, então o cliente pede
// aqui e a EQUIPE manda um link no WhatsApp dele. A tela do checkout
// fica aguardando e consulta o status até o link ser confirmado.
export const requestManualVerification = (token) =>
  callAccount({ action: 'verify_manual_request', token });

export const fetchManualVerificationStatus = (token) =>
  callAccount({ action: 'verify_manual_status', token });

// Landing do link (?confirmar=TOKEN): info NÃO consome o link (só
// mostra nome + telefone mascarado pra pessoa reconhecer); o confirm
// é o toque explícito em "Confirmar meu número".
export const fetchVerifyLinkInfo = (linkToken) =>
  callAccount({ action: 'verify_link_info', link_token: linkToken });

export const confirmVerifyLink = (linkToken) =>
  callAccount({ action: 'verify_link_confirm', link_token: linkToken });

// Recuperação por posse: conta já verificada recebe o código no
// próprio WhatsApp, digita no site e define senha nova (código de
// recuperação continua existindo como caminho paralelo).
export const startWhatsappRecovery = (phone) =>
  callAccount({ action: 'recover_whatsapp_start', phone });

export const finishWhatsappRecovery = ({ phone, code, newPassword }) =>
  callAccount({ action: 'recover_whatsapp_finish', phone, code, newPassword });
