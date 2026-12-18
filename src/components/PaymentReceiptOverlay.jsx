import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, ClipboardList, Clock, MessageCircle, Store, Truck, X } from 'lucide-react';
import { formatBRL } from '../lib/format';
import { effectiveFulfillmentStatus } from '../lib/fulfillment';
import FulfillmentTimeline from './FulfillmentTimeline';

// Recibo da volta do Mercado Pago. A URL (?pagamento=sucesso) NÃO é
// prova de pagamento: quem confirma é o status autenticado no
// servidor. Sacola só limpa com paid confirmado (App decide); aqui é
// só a tela: número, itens, valor pago, método, paid_at e as etapas
// do pedido (recebido → separado → pronto/enviado → entregue).
// Texto honesto: nunca dizer "separado" antes da loja separar.
const PaymentReceiptOverlay = ({ receipt, onClose, onTrackOrder, storeWhatsapp, viewportOverlayStyle }) => {
  const status = receipt?.status;
  const data = receipt?.data || {};
  const items = Array.isArray(data.items) ? data.items : [];
  const metodo = data.payment_method === 'pix' ? 'Pix' : data.payment_method === 'card' ? 'Cartão' : 'Pagamento online';
  const orderNumber = data.order_number || receipt?.orderNumber || '';
  const waLink = `https://wa.me/${String(storeWhatsapp || '5534984148067').replace(/\D/g, '')}?text=${encodeURIComponent(
    `Oi! Acabei de pagar o pedido #${orderNumber} no site. Podem me passar as infos da retirada?`,
  )}`;
  // Recibo pago: etapa efetiva vem do backend; sem fulfillment_status
  // ainda é "recebido" (aguardando separação), nunca "separado".
  const paidOrder = { ...data, paid: status === 'paid' ? true : data.paid };
  const fulfillmentStatus = effectiveFulfillmentStatus(paidOrder);
  const enviado = fulfillmentStatus === 'enviado' || Boolean(data.shipped_at);

  const trackButton = onTrackOrder && (
    <button
      type="button"
      onClick={onTrackOrder}
      data-testid="receipt-track-order"
      className="flex items-center justify-center gap-2 w-full min-h-[52px] py-4 bg-[oklch(0.54_0.15_264)] text-white rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
    >
      <ClipboardList size={15} /> Acompanhar meu pedido
    </button>
  );
  const whatsappButton = (label) => (
    <a
      href={waLink}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="receipt-whatsapp"
      className="flex items-center justify-center gap-2 w-full min-h-[52px] py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
    >
      <MessageCircle size={15} /> {label}
    </a>
  );

  return (
    <AnimatePresence>
      {receipt && (
        <motion.div
          key="payment-receipt"
          className="fixed inset-x-0 z-[210] bg-black/95 backdrop-blur-xl flex items-center justify-center p-4 overflow-hidden"
          style={viewportOverlayStyle}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.97 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            data-testid="payment-receipt"
            role="dialog"
            aria-modal="true"
            aria-label={status === 'paid' ? 'Pagamento aprovado' : 'Status do pagamento'}
            className="bg-zinc-950 w-full max-w-sm max-h-full overflow-y-auto rounded-[28px] p-5 space-y-3 shadow-2xl border border-white/10 relative"
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar recibo"
              className="absolute top-3 right-3 w-11 h-11 flex items-center justify-center text-zinc-400 bg-zinc-900 rounded-full touch-manipulation z-10"
            >
              <X size={16} />
            </button>

            {status === 'confirming' && (
              <div className="text-center space-y-3 py-6" data-testid="receipt-confirming">
                <div className="w-20 h-20 bg-flux/10 text-flux rounded-full flex items-center justify-center mx-auto border border-flux/20">
                  <Clock size={36} className="animate-pulse" />
                </div>
                <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Confirmando pagamento</h3>
                <p className="text-zinc-400 text-[11px] font-bold leading-snug px-2">
                  Você voltou do pagamento do pedido #{receipt.orderNumber}. Estamos conferindo com o banco — leva só alguns segundos, não paga de novo.
                </p>
              </div>
            )}

            {status === 'paid' && (
              <div className="space-y-3" data-testid="receipt-paid">
                <div className="text-center space-y-2">
                  <div className="w-14 h-14 bg-flux/10 text-flux rounded-full flex items-center justify-center mx-auto border border-flux/20">
                    <CheckCircle2 size={30} />
                  </div>
                  <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Pagamento aprovado!</h3>
                  <div className="inline-block bg-gunmetal border border-white/10 rounded-xl px-4 py-1.5">
                    <span className="text-[9px] text-zinc-500 uppercase font-black block">Pedido</span>
                    <span className="text-flux font-black text-lg tracking-widest leading-tight">#{orderNumber}</span>
                  </div>
                </div>

                {items.length > 0 && (
                  <div className="bg-zinc-900 rounded-2xl p-3.5 border border-white/5 space-y-1">
                    {items.map((it, i) => (
                      <div key={i} className="text-[11px] text-zinc-300 font-bold flex justify-between gap-2">
                        <span className="truncate">{it.qty || 1}x {it.name} <span className="text-flux">({it.size || 'U'})</span></span>
                        <span className="text-zinc-500 shrink-0">{formatBRL((it.price || 0) * (it.qty || 1))}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="bg-zinc-900 rounded-2xl p-3.5 border border-white/5 grid grid-cols-2 gap-x-3 gap-y-2.5 text-[11px] font-bold">
                  <div><span className="text-zinc-500 uppercase block text-[9px]">Valor pago</span><span className="text-flux text-[15px] font-black">{formatBRL(data.payment_amount ?? data.amount ?? data.value ?? 0)}</span></div>
                  <div><span className="text-zinc-500 uppercase block text-[9px]">Método</span><span className="text-white">{metodo}</span></div>
                  {data.paid_at && (
                    <div><span className="text-zinc-500 uppercase block text-[9px]">Pago em</span><span className="text-white">{new Date(data.paid_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></div>
                  )}
                  <div>
                    <span className="text-zinc-500 uppercase block text-[9px]">Entrega</span>
                    <span className="text-white flex items-center gap-1.5">
                      {enviado ? <><Truck size={13} /> Envio</> : <><Store size={13} /> Retirada na loja</>}
                    </span>
                  </div>
                </div>

                <div className="bg-zinc-900 rounded-2xl p-3.5 border border-white/5">
                  <h4 className="text-[9px] text-zinc-500 uppercase font-black tracking-widest mb-2.5">Etapas do pedido</h4>
                  <FulfillmentTimeline order={paidOrder} variant="full" />
                </div>

                <div className="space-y-2 sticky bottom-0 bg-zinc-950 pt-2 pb-1 -mb-1">
                  {trackButton}
                  {whatsappButton('Falar no WhatsApp')}
                </div>
              </div>
            )}

            {(status === 'pending' || status === 'unavailable') && (
              <div className="text-center space-y-3 py-4" data-testid="receipt-pending">
                <div className="w-20 h-20 bg-amber-400/10 text-amber-400 rounded-full flex items-center justify-center mx-auto border border-amber-400/20">
                  <Clock size={36} />
                </div>
                <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Pagamento em confirmação</h3>
                <p className="text-zinc-400 text-[11px] font-bold leading-snug px-2">
                  {status === 'pending'
                    ? `O pedido #${receipt.orderNumber} ainda não confirmou o pagamento. Assim que cair, ele aparece como pago em Meus Pedidos — não precisa pagar de novo.`
                    : `Não consegui conferir o pagamento do pedido #${receipt.orderNumber} agora. Sua sacola continua guardada; confere em Meus Pedidos ou chama a loja no WhatsApp.`}
                </p>
                <div className="space-y-2 pt-1">
                  {trackButton}
                  {whatsappButton('Falar no WhatsApp')}
                </div>
              </div>
            )}

            {status === 'failed' && (
              <div className="text-center space-y-3 py-4" data-testid="receipt-failed">
                <div className="w-20 h-20 bg-red-500/10 text-red-400 rounded-full flex items-center justify-center mx-auto border border-red-500/20">
                  <AlertTriangle size={36} />
                </div>
                <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Pagamento não concluído</h3>
                <p className="text-zinc-400 text-[11px] font-bold leading-snug px-2">
                  Nada foi cobrado e sua sacola continua aqui. Tenta de novo pelo checkout ou fecha pelo WhatsApp.
                </p>
                {whatsappButton('Fechar pelo WhatsApp')}
              </div>
            )}

            {status !== 'paid' && (
              <button type="button" onClick={onClose} className="w-full min-h-[44px] py-3 text-zinc-500 hover:text-white font-black text-[10px] uppercase tracking-widest touch-manipulation">
                Fechar
              </button>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default PaymentReceiptOverlay;
