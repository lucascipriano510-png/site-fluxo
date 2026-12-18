import { formatBRL } from '../lib/format';

// Badge de pagamento do pedido (Meus Pedidos + drawer). Pedido legado
// sem campos de pagamento não ganha badge nenhum — nada inventado.
// Reserva viva ganha "Retomar pagamento" (mesma preferência/reuso
// server-side; expirada não promete link morto).
const OrderPaymentBadge = ({ order, onResumePayment, resuming }) => {
  const metodo = order.payment_method === 'pix' ? 'Pix' : order.payment_method === 'card' ? 'cartão' : null;
  if (order.paid_at) {
    return (
      <div className="flex items-center justify-between mt-2" data-testid={`order-payment-${order.order_number}`}>
        <span className="text-[8px] font-black uppercase px-2 py-1 rounded-full text-flux bg-flux/10">
          Pago{metodo ? ` no ${metodo}` : ''}
        </span>
        <span className="text-[11px] font-black text-flux">
          {formatBRL(order.payment_amount ?? order.value ?? 0)}
        </span>
      </div>
    );
  }
  const reservaViva = order.payment_reserved_until
    && new Date(order.payment_reserved_until).getTime() > Date.now()
    && ['pending', 'in_process'].includes(order.payment_status)
    && String(order.status || '').toUpperCase() === 'NOVO';
  if (reservaViva) {
    const ate = new Date(order.payment_reserved_until)
      .toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return (
      <div className="mt-2 space-y-2" data-testid={`order-payment-${order.order_number}`}>
        <div className="flex items-center justify-between">
          <span className="text-[8px] font-black uppercase px-2 py-1 rounded-full text-amber-400 bg-amber-400/10">
            Aguardando pagamento{metodo ? ` · ${metodo}` : ''}
          </span>
          <span className="text-[10px] font-bold text-zinc-500">reserva até {ate}</span>
        </div>
        {onResumePayment && (
          <button
            type="button"
            onClick={() => onResumePayment(order)}
            disabled={resuming}
            className="w-full py-3 bg-flux text-flux-ink rounded-xl font-black text-[10px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60"
            data-testid={`order-resume-${order.order_number}`}
          >
            {resuming ? 'Gerando pagamento...' : `Retomar pagamento${order.payment_amount ? ` · ${formatBRL(order.payment_amount)}` : ''}`}
          </button>
        )}
      </div>
    );
  }
  if (['expired', 'rejected', 'cancelled'].includes(order.payment_status)) {
    return (
      <div className="mt-2" data-testid={`order-payment-${order.order_number}`}>
        <span className="text-[8px] font-black uppercase px-2 py-1 rounded-full text-zinc-400 bg-zinc-800">
          Pagamento online não concluído
        </span>
      </div>
    );
  }
  return null;
};

export default OrderPaymentBadge;
