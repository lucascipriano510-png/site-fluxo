// Gate do pagamento online (Pix/cartão) — decisão pura, testável.
// WhatsApp NUNCA passa por aqui: gate é só pro dinheiro online, onde
// conta + telefone verificado protegem pedido, recibo e recompra.
//
// ok=true  -> logado + verificado + telefone do checkout == conta:
//             zero atrito, segue direto pro pedido/pagamento.
// step     -> passo inline no checkout (sem sair da tela, sem beco):
//   'account'        criar conta / entrar reaproveitando nome+telefone
//   'phone_mismatch' telefone do checkout != telefone da conta:
//                    correção guiada (usar o da conta ou trocar de conta)
//   'verify'         confirmar o número digitando o código que a loja envia no WhatsApp
import { canonicalPhoneBR, phonesMatchBR } from './phone.js';

export function decidePaymentGate({ token, profile, leadPhone }) {
  if (!token || !profile?.phone) return { ok: false, step: 'account' };
  if (leadPhone && !phonesMatchBR(leadPhone, profile.phone)) {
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
