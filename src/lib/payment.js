// Pagamento online (Mercado Pago) pelo navegador.
// create_preference e status exigem o token da conta: a trava de
// verdade é server-side (conta + telefone verificado + mesmo número);
// aqui só transportamos e traduzimos o erro de máquina.
import { supabase } from './supabaseClient';

const callPayment = async (body) => {
  const { data, error } = await supabase.functions.invoke('mercado-pago', { body });
  if (error) {
    let code = null;
    let msg = 'Pagamento indisponível no momento.';
    try {
      const j = await error.context?.json();
      code = j?.error || null;
      if (j?.message) msg = j.message;
    } catch {}
    const e = new Error(msg);
    e.status = error.context?.status;
    e.code = code;
    throw e;
  }
  return data;
};

export const createPaymentPreference = ({ orderNumber, phone, method, accountToken }) =>
  callPayment({
    action: 'create_preference',
    order_number: orderNumber,
    phone,
    method,
    account_token: accountToken,
  });

// Recibo autenticado: só o dono da conta lê o próprio pagamento.
export const fetchPaymentStatus = ({ orderNumber, phone, accountToken }) =>
  callPayment({
    action: 'status',
    order_number: orderNumber,
    phone,
    account_token: accountToken,
  });
