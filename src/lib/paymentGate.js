// Gate do pagamento online (Pix/cartão) — decisão pura, testável.
// WhatsApp NUNCA passa por aqui: gate é só pro dinheiro online, onde
// conta + telefone verificado protegem pedido, recibo e recompra.
//
// ok=true  -> logado + verificado + (telefone do checkout == conta OU
//             checkout ainda sem telefone — a primeira tela agora é só
//             opções de pagamento, cadastro vem depois de escolher; o
//             pedido usa nome/telefone do perfil): zero atrito.
// step     -> passo inline no checkout (sem sair da tela, sem beco):
//   'account'        criar conta / entrar reaproveitando nome+telefone
//   'phone_mismatch' telefone do checkout != telefone da conta:
//                    correção guiada (usar o da conta ou trocar de conta)
//   'verify'         confirmar o número digitando o código que a loja envia no WhatsApp
import { canonicalPhoneBR, phonesMatchBR } from './phone.js';

export function decidePaymentGate({ token, profile, leadPhone }) {
  if (!token || !profile?.phone) return { ok: false, step: 'account' };
  // Só telefone VÁLIDO e diferente vira mismatch. Vazio/parcial é
  // "ainda não informou" (checkout opções-primeiro): vale o da conta.
  const leadCanonico = canonicalPhoneBR(leadPhone);
  if (leadCanonico.length >= 10 && !phonesMatchBR(leadCanonico, profile.phone)) {
    return {
      ok: false,
      step: 'phone_mismatch',
      accountPhone: canonicalPhoneBR(profile.phone),
      leadPhone: canonicalPhoneBR(leadPhone),
    };
  }
  if (!profile.phone_verified_at) return { ok: false, step: 'verify' };
  return { ok: true };
}
