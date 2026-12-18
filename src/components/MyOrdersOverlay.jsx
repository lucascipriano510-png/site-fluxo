import { AnimatePresence, motion } from 'framer-motion';
import { ClipboardList, X } from 'lucide-react';
import { formatBRL } from '../lib/format';
import { customerStages, fulfillmentStatusText, isPaidOrder } from '../lib/fulfillment';
import FulfillmentTimeline from './FulfillmentTimeline';
import OrderPaymentBadge from './OrderPaymentBadge';

const formatStageDate = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

// Meus Pedidos (conta com senha). Pedido pago mostra badge de pago +
// timeline compacta da etapa (recebido → separado → pronto/enviado →
// entregue) com as datas que o backend já registrou. O status
// genérico CONCLUÍDO nunca esconde a etapa: pago + recebido lê
// "Aguardando separação". Aguardando pagamento mantém o retomar.
const MyOrdersOverlay = ({
  accountToken,
  myOrdersResults,
  onResumePayment,
  resumingOrder,
  setAuthForm,
  setAuthMode,
  setDrawerTab,
  setMyOrdersPhone,
  setMyOrdersResults,
  setShowMyOrders,
  setShowUserDrawer,
  showMyOrders,
  userProfile,
  viewportOverlayStyle,
}) => (
<AnimatePresence>
      {showMyOrders && (
        <motion.div
          key="my-orders-modal"
          className="fixed inset-x-0 z-[200] bg-black/95 backdrop-blur-xl flex items-center justify-center p-4 overflow-hidden"
          style={viewportOverlayStyle}
          data-testid="modal-my-orders"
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
            role="dialog"
            aria-modal="true"
            aria-label="Meus pedidos"
            className="bg-zinc-950 w-full max-w-sm rounded-[32px] p-6 space-y-5 shadow-2xl border border-white/10 relative overflow-hidden max-h-[90vh] flex flex-col">
	            <button onClick={() => { setShowMyOrders(false); setMyOrdersResults(null); setMyOrdersPhone(''); }} aria-label="Fechar meus pedidos" className="absolute top-3 right-3 w-11 h-11 flex items-center justify-center text-zinc-400 bg-zinc-900 rounded-full touch-manipulation z-10" data-testid="btn-close-my-orders"><X size={16}/></button>
	            <div className="text-center space-y-2 shrink-0">
	              <div className="w-16 h-16 bg-flux/10 text-flux rounded-2xl flex items-center justify-center mx-auto border border-flux/20"><ClipboardList size={28}/></div>
	              <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Meus Pedidos</h3>
	              <p className="text-zinc-500 text-[10px] font-bold uppercase tracking-widest">
	                {accountToken ? 'Pedidos da sua conta' : 'Entre na sua conta para consultar'}
	              </p>
	            </div>

	            {/* Consulta por telefone digitado MORREU: era qualquer um vendo pedido
	                de qualquer um. Agora pedidos exigem a conta com senha. */}
	            {!accountToken && (
	              <button
	                onClick={() => {
	                  setShowMyOrders(false);
	                  setDrawerTab('profile');
	                  setAuthMode(userProfile?.phone ? 'signup' : 'login');
	                  if (userProfile?.phone) setAuthForm(f => ({ ...f, name: userProfile.name || '', phone: userProfile.phone || '' }));
	                  setShowUserDrawer(true);
	                }}
	                className="w-full min-h-[52px] py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation shrink-0"
	                data-testid="btn-my-orders-login"
	              >
	                Entrar na minha conta
	              </button>
	            )}

	            <div className="flex-1 overflow-y-auto space-y-3 -mx-2 px-2">
	              {myOrdersResults === null ? (
	                <div className="text-center py-8 text-zinc-400 text-[10px] font-bold uppercase tracking-widest">{accountToken ? 'Carregando...' : 'Seus pedidos aparecem aqui depois de entrar'}</div>
	              ) : myOrdersResults.length === 0 ? (
	                <div className="text-center py-8 text-zinc-400 text-[10px] font-bold uppercase tracking-widest">Nenhum pedido encontrado para este número</div>
	              ) : (
	                myOrdersResults.map((row) => {
	                  const its = typeof row.items === 'string' ? (() => { try { return JSON.parse(row.items); } catch { return []; } })() : (row.items || []);
	                  const paid = isPaidOrder(row);
	                  const st = String(row.status || 'NOVO').toUpperCase();
	                  const stMap = { 'CONFIRMED': 'CONCLUÍDO', 'CONCLUIDO': 'CONCLUÍDO', 'CANCELLED': 'CANCELADO' };
	                  // Pago: o chip é a etapa real, não o CONCLUÍDO genérico.
	                  const status = paid ? fulfillmentStatusText(row) : (stMap[st] || st);
	                  const color = paid ? 'text-flux bg-flux/10' : status === 'CONCLUÍDO' ? 'text-flux bg-flux/10' : status === 'CANCELADO' ? 'text-red-500 bg-red-500/10' : status === 'EM ATENDIMENTO' ? 'text-amber-500 bg-amber-500/10' : 'text-zinc-300 bg-zinc-800';
	                  const datedStages = paid
	                    ? customerStages(row).filter((s) => s.state !== 'upcoming' && formatStageDate(s.at))
	                    : [];
	                  return (
	                    <div key={row.id} className="bg-zinc-900 rounded-2xl p-4 border border-white/5" data-testid={`my-order-${row.order_number}`}>
	                      <div className="flex justify-between items-center gap-2 mb-2">
	                        <span className="text-[10px] font-black uppercase text-white">#{row.order_number}</span>
	                        <span className={`text-[8px] font-black uppercase px-2 py-1 rounded-full text-right ${color}`}>{status}</span>
	                      </div>
	                      <div className="text-[9px] text-zinc-500 font-bold uppercase mb-2">{row.created_at ? new Date(row.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</div>
	                      <div className="space-y-1">
	                        {(its || []).map((it, i) => (
	                          <div key={i} className="text-[10px] text-zinc-300 font-bold flex justify-between">
	                            <span className="truncate pr-2">{it.qty || 1}x {it.name} <span className="text-flux">({it.size || 'U'})</span></span>
	                            <span className="text-zinc-500 shrink-0">{formatBRL(it.price || 0)}</span>
	                          </div>
	                        ))}
	                      </div>
	                      <div className="flex justify-between items-center pt-2 mt-2 border-t border-white/5">
	                        <span className="text-[9px] text-zinc-500 font-black uppercase">Total</span>
	                        <span className="text-[13px] font-black text-flux">{formatBRL(row.value || 0)}</span>
	                      </div>
                      <OrderPaymentBadge order={row} onResumePayment={onResumePayment} resuming={resumingOrder === row.order_number} />
                      {paid && (
                        <div className="mt-3 pt-3 border-t border-white/5" data-testid={`my-order-stages-${row.order_number}`}>
                          <FulfillmentTimeline order={row} variant="compact" />
                          {datedStages.length > 0 && (
                            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2.5">
                              {datedStages.map((s) => (
                                <span key={s.id} className="text-[9px] font-bold text-zinc-500">
                                  <span className="text-zinc-300 uppercase">{s.shortLabel}</span> {formatStageDate(s.at)}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
	                    </div>
	                  );
	                })
	              )}
            </div>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>
);

export default MyOrdersOverlay;
