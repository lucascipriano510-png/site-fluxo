import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, CreditCard, Lock, MessageCircle, ShieldCheck, X, Zap } from 'lucide-react';
import { cartSnapshot, emitSignal, setKnownLead } from '../lib/leadSignals';
import { formatBRL } from '../lib/format';
import PixIcon from './PixIcon';
import VerifyPhoneStep from './VerifyPhoneStep';
import { formatPhoneBR } from '../lib/phone';
import { startWhatsappRecovery, finishWhatsappRecovery } from '../lib/account';

// Checkout OPÇÕES PRIMEIRO (ordem da dona): a primeira tela é só os 3
// caminhos de fechamento com preço — cadastro/contato vem DEPOIS de
// escolher. Pix/cartão caem no gate (conta + número confirmado, que
// coleta nome/telefone/senha); WhatsApp pede só nome+WhatsApp num
// passo simples, e só se ainda não tiver (lead conhecido vai direto).
// Pix (5% OFF) e cartão são pagamento online pra RETIRADA na loja;
// entrega/frete só combinando pelo WhatsApp. Cartão parcela em até 2x
// só em compra a partir de R$50; abaixo disso é 1x, sem promessa de
// parcela. Não anunciar juros zero enquanto a conta do Mercado Pago não
// ativar essa condição. Sem frete grátis e sem parcelamento acima de 2x.
const LeadModalOverlay = ({
  cart,
  checkoutOrderNumber,
  checkoutPaymentNotice,
  checkoutSuccess,
  contactError,
  contactStep,
  currentLead,
  finalizeMode,
  handleFinalize,
  isLoading,
  onCloseModal,
  onCloseSuccess,
  onContactCancel,
  onContactSubmit,
  paymentGate,
  storeWhatsapp,
  setCheckoutSuccess,
  setCurrentLead,
  setShowLeadModal,
  showLeadModal,
  showToast,
  totalCheio,
  totalPix,
  viewportOverlayStyle,
  whatsappLink,
}) => {
  const pixTemDesconto = Number(totalCheio) - Number(totalPix) > 0.01;
  // Regra esclarecida pela Vitoria em 2026-12-18: o mínimo de R$50 é da
  // COMPRA pra parcelar (não por parcela). Abaixo de R$50 o cartão é 1x
  // e o checkout não promete 2x que o Mercado Pago não vai oferecer.
  const podeParcelar2x = Number(totalCheio) >= 50;
  // Esqueci minha senha no checkout: código de 6 dígitos no WhatsApp
  // (template aprovado fora da janela), senha nova no campo do gate.
  const [recoverWA, setRecoverWA] = useState(null);
  const iniciarRecuperacaoGate = async () => {
    const phone = String(currentLead.phone || '').replace(/\D/g, '');
    if (phone.length < 10) { setRecoverWA({ error: 'Informe seu WhatsApp com DDD primeiro.' }); return; }
    setRecoverWA((r) => ({ ...(r || {}), busy: true, error: null, phone }));
    try {
      const data = await startWhatsappRecovery(phone);
      setRecoverWA({ busy: false, error: null, sent: true, phone, codigo: '', expiresAt: data.expires_at, cooldownAte: Date.now() + 60_000 });
    } catch (e) {
      if (e?.code === 'cooldown') {
        setRecoverWA((r) => ({ ...(r || {}), busy: false, sent: true, phone, codigo: r?.codigo || '', cooldownAte: Date.now() + (e.retry_after_seconds || 60) * 1000, error: e.message }));
        return;
      }
      setRecoverWA((r) => ({ ...(r || {}), busy: false, error: e?.message || 'Não consegui enviar o código.', phone }));
    }
  };
  const finalizarRecuperacaoGate = async () => {
    if (!recoverWA?.sent || recoverWA.busy) return;
    if (String(recoverWA.codigo || '').length !== 6) { setRecoverWA((r) => ({ ...r, error: 'Digita os 6 dígitos do código.' })); return; }
    if (String(paymentGate.password || '').length < 6) { setRecoverWA((r) => ({ ...r, error: 'Define a senha nova (mínimo 6) no campo acima.' })); return; }
    setRecoverWA((r) => ({ ...r, busy: true, error: null }));
    try {
      const data = await finishWhatsappRecovery({ phone: recoverWA.phone, code: recoverWA.codigo, newPassword: paymentGate.password });
      setRecoverWA(null);
      paymentGate.onRecovered?.(data);
    } catch (e) {
      setRecoverWA((r) => ({ ...r, busy: false, codigo: '', error: e?.message || 'Erro. Tenta de novo.' }));
    }
  };
  const opcoes = [
    {
      mode: 'pix',
      testId: 'checkout-pix',
      titulo: 'Pagar no Pix',
      badge: pixTemDesconto ? '5% OFF' : null,
      sub: 'Retirada na loja',
      preco: totalPix,
      precoSub: 'à vista',
      carregando: 'Gerando pagamento...',
      className: 'border-[#32bcad]/50 bg-[#32bcad]/10 active:bg-[#32bcad]/20',
      icon: <span className="w-10 h-10 shrink-0 rounded-xl bg-[#32bcad] text-zinc-950 flex items-center justify-center"><PixIcon size={20} /></span>,
    },
    {
      mode: 'card',
      testId: 'checkout-card',
      titulo: podeParcelar2x ? 'Cartão em até 2x' : 'Cartão de crédito',
      badge: null,
      sub: podeParcelar2x
        ? 'Retirada na loja · compras a partir de R$50'
        : 'Retirada na loja · 1x no cartão',
      preco: totalCheio,
      precoSub: podeParcelar2x ? 'em até 2x' : '1x no cartão',
      carregando: 'Gerando pagamento...',
      className: 'border-white/10 bg-zinc-900 active:bg-zinc-800',
      icon: <span className="w-10 h-10 shrink-0 rounded-xl bg-white text-zinc-950 flex items-center justify-center"><CreditCard size={20} /></span>,
    },
    {
      mode: 'whatsapp',
      testId: 'checkout-whatsapp',
      titulo: 'Finalizar pelo WhatsApp',
      badge: null,
      sub: 'Frete e entrega combinados na conversa',
      preco: totalCheio,
      precoSub: 'a combinar',
      carregando: 'Processando...',
      className: 'border-whatsapp/40 bg-whatsapp/10 active:bg-whatsapp/20',
      icon: <span className="w-10 h-10 shrink-0 rounded-xl bg-whatsapp text-zinc-950 flex items-center justify-center"><MessageCircle size={20} /></span>,
    },
  ];

  return (
    <AnimatePresence>
      {showLeadModal && (
        <motion.div
          key="lead-modal"
          className="fixed inset-x-0 z-[200] bg-black/95 backdrop-blur-xl flex items-center justify-center p-4 overflow-hidden"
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
            data-testid="lead-modal"
            className="bg-zinc-950 w-full max-w-sm max-h-full overflow-y-auto rounded-[28px] p-6 space-y-5 shadow-2xl border border-white/10 relative">
            <button onClick={() => { if (onCloseModal) { onCloseModal(); return; } setShowLeadModal(false); if (checkoutSuccess && onCloseSuccess) onCloseSuccess(); setCheckoutSuccess(false); }} aria-label="Fechar" className="absolute top-4 right-4 w-11 h-11 text-zinc-500 bg-zinc-900 rounded-full touch-manipulation z-10 flex items-center justify-center"><X size={16} /></button>
            {paymentGate?.step ? (
              /* Gate do pagamento online (Pix/cartão): conta + número
                 confirmado, inline, reaproveitando nome/telefone.
                 WhatsApp nunca tem parede — a saída fica sempre aqui. */
              <div className="animate-in space-y-4" data-testid="payment-gate">
                <div className="text-center space-y-1 mt-2">
                  <div className="w-14 h-14 bg-white text-zinc-950 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-xl"><Lock size={24} /></div>
                  <h3 className="text-xl font-black uppercase text-white tracking-tighter">
                    {paymentGate.mode === 'pix' ? 'Pagar no Pix' : 'Pagar no cartão'}
                  </h3>
                  <p className="text-zinc-400 text-[10px] font-bold uppercase">
                    Pagamento online pede conta com número confirmado — protege seu pedido e seu recibo.
                  </p>
                </div>

                {paymentGate.error && (
                  <p className="text-amber-300 text-[11px] font-bold bg-amber-400/10 border border-amber-400/30 rounded-xl px-4 py-3" data-testid="gate-error">
                    {paymentGate.error}
                  </p>
                )}

                {paymentGate.recovery ? (
                  <div className="space-y-4">
                    <div className="rounded-2xl border-2 border-dashed border-amber-400/40 bg-amber-400/[0.06] p-5 text-center space-y-1">
                      <p className="text-[9px] font-black uppercase tracking-[0.2em] text-zinc-500">Seu código de recuperação</p>
                      <p className="text-2xl font-black tracking-[0.12em] text-amber-400" data-testid="gate-recovery-code">{paymentGate.recovery}</p>
                    </div>
                    <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-wide leading-relaxed">
                      Anota ou tira print agora: é ele que devolve sua conta se você esquecer a senha. Não aparece de novo.
                    </p>
                    <button type="button" onClick={paymentGate.onRecoveryOk} className="w-full py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation" data-testid="gate-recovery-ok">
                      Anotei — continuar
                    </button>
                  </div>
                ) : paymentGate.step === 'account' ? (
                  <div className="space-y-3">
                    {paymentGate.authMode !== 'recover' ? (
                      <div className="grid grid-cols-2 gap-1 p-1 bg-zinc-900 rounded-2xl border border-white/5">
                        <button type="button" onClick={() => paymentGate.setAuthMode('signup')} className={`min-h-[44px] py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest touch-manipulation ${paymentGate.authMode === 'signup' ? 'bg-white text-zinc-950' : 'text-zinc-500'}`} data-testid="gate-tab-signup">Criar conta</button>
                        <button type="button" onClick={() => paymentGate.setAuthMode('login')} className={`min-h-[44px] py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest touch-manipulation ${paymentGate.authMode === 'login' ? 'bg-white text-zinc-950' : 'text-zinc-500'}`} data-testid="gate-tab-login">Já tenho conta</button>
                      </div>
                    ) : (
                      <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest leading-relaxed">
                        Esqueci minha senha: a loja envia um código de 6 dígitos pro seu WhatsApp, você digita aqui e define a senha nova.
                      </p>
                    )}
                    {paymentGate.authMode !== 'recover' && (
                      <div className="space-y-1"><label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">Nome Completo</label><input placeholder="Ex: João da Silva" className="w-full p-3.5 bg-zinc-900 border border-white/5 rounded-xl text-[16px] font-bold text-white outline-none focus:border-white/30 client-input" value={currentLead.name} onChange={e => setCurrentLead({ ...currentLead, name: e.target.value })} data-testid="gate-name" /></div>
                    )}
                    <div className="space-y-1"><label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">WhatsApp (Com DDD)</label><input placeholder="Ex: 34999999999" type="tel" className="w-full p-3.5 bg-zinc-900 border border-white/5 rounded-xl text-[16px] font-bold text-white outline-none focus:border-white/30 client-input" value={currentLead.phone} onChange={e => setCurrentLead({ ...currentLead, phone: e.target.value.replace(/\D/g, '') })} data-testid="gate-phone" /></div>
                    <div className="space-y-1"><label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">{paymentGate.authMode === 'recover' ? 'Senha nova' : 'Senha'}</label><input placeholder={paymentGate.authMode === 'signup' ? 'Crie uma senha (mín. 6)' : paymentGate.authMode === 'recover' ? 'Senha nova (mín. 6)' : 'Sua senha'} type="password" className="w-full p-3.5 bg-zinc-900 border border-white/5 rounded-xl text-[16px] font-bold text-white outline-none focus:border-white/30 client-input" value={paymentGate.password} onChange={e => paymentGate.setPassword(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && paymentGate.authMode !== 'recover') paymentGate.onAuthSubmit(); }} data-testid="gate-password" /></div>
                    {paymentGate.authMode === 'recover' ? (
                      recoverWA?.sent ? (
                        <div className="space-y-3 rounded-2xl border border-white/10 bg-zinc-900 p-4" data-testid="gate-recover-step">
                          <p className="text-zinc-300 text-[11px] font-bold leading-snug">
                            Se esse WhatsApp tiver conta, a loja enviou um código de 6 dígitos pra {formatPhoneBR(recoverWA.phone)}. Digita ele aqui. Vale por 10 minutos.
                          </p>
                          <input
                            value={recoverWA.codigo || ''}
                            onChange={(e) => setRecoverWA((r) => ({ ...r, codigo: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            placeholder="000000"
                            disabled={recoverWA.busy}
                            className="w-full py-3.5 bg-zinc-950 border border-white/10 rounded-xl text-center text-[24px] font-black tracking-[0.35em] text-white placeholder:text-zinc-700 outline-none focus:border-flux/50 disabled:opacity-50 client-input"
                            data-testid="gate-recover-code"
                            aria-label="Código de 6 dígitos recebido no WhatsApp"
                          />
                          {recoverWA.error && <p className="text-amber-300 text-[11px] font-bold">{recoverWA.error}</p>}
                          <button type="button" onClick={finalizarRecuperacaoGate} disabled={recoverWA.busy || String(recoverWA.codigo || '').length !== 6} className="w-full py-3.5 bg-flux text-flux-ink rounded-xl font-black text-[10px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-50" data-testid="gate-recover-finish">
                            {recoverWA.busy ? 'Conferindo...' : 'Redefinir senha e continuar'}
                          </button>
                          <button type="button" onClick={iniciarRecuperacaoGate} disabled={recoverWA.busy} className="w-full min-h-[44px] py-2 text-zinc-400 font-black text-[10px] uppercase tracking-widest touch-manipulation disabled:opacity-50" data-testid="gate-recover-resend">
                            Não chegou — reenviar código
                          </button>
                        </div>
                      ) : (
                        <>
                          <button type="button" onClick={iniciarRecuperacaoGate} disabled={recoverWA?.busy} className="flex items-center justify-center gap-2 w-full py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60" data-testid="gate-recover-start">
                            <MessageCircle size={13} /> {recoverWA?.busy ? 'Enviando código...' : 'Receber código no meu WhatsApp'}
                          </button>
                          {recoverWA?.error && <p className="text-amber-300 text-[11px] font-bold">{recoverWA.error}</p>}
                        </>
                      )
                    ) : (
                      <button type="button" onClick={paymentGate.onAuthSubmit} disabled={paymentGate.busy} className="w-full py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60" data-testid="gate-auth-submit">
                        {paymentGate.busy ? 'Processando...' : paymentGate.authMode === 'signup' ? 'Criar conta e continuar' : 'Entrar e continuar'}
                      </button>
                    )}
                    {paymentGate.authMode === 'login' && (
                      <button type="button" onClick={() => { setRecoverWA(null); paymentGate.setAuthMode('recover'); }} className="w-full min-h-[44px] py-1 text-[10px] font-black uppercase tracking-widest text-zinc-400 touch-manipulation" data-testid="gate-forgot">
                        Esqueci minha senha
                      </button>
                    )}
                    {paymentGate.authMode === 'recover' && (
                      <button type="button" onClick={() => { setRecoverWA(null); paymentGate.setAuthMode('login'); }} className="w-full min-h-[44px] py-1 text-[10px] font-black uppercase tracking-widest text-zinc-400 touch-manipulation" data-testid="gate-recover-back">
                        Voltar pro login
                      </button>
                    )}
                  </div>
                ) : paymentGate.step === 'phone_mismatch' ? (
                  <div className="space-y-3" data-testid="gate-phone-mismatch">
                    <p className="text-zinc-300 text-[12px] font-bold leading-snug">
                      Sua conta é do número <span className="text-white">{formatPhoneBR(paymentGate.accountPhone)}</span>,
                      mas o pedido está com <span className="text-white">{formatPhoneBR(currentLead.phone)}</span>.
                      Pagamento online só fecha no número da conta — escolhe como seguir:
                    </p>
                    <button type="button" onClick={paymentGate.onUseAccountPhone} className="w-full py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation" data-testid="gate-use-account-phone">
                      Usar {formatPhoneBR(paymentGate.accountPhone)} no pedido
                    </button>
                    <button type="button" onClick={paymentGate.onSwitchAccount} className="w-full py-3.5 bg-zinc-900 border border-white/10 text-white rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation" data-testid="gate-switch-account">
                      Entrar com outra conta
                    </button>
                  </div>
                ) : (
                  <VerifyPhoneStep
                    accountToken={paymentGate.accountToken}
                    phone={paymentGate.accountPhone || currentLead.phone}
                    storeWhatsapp={storeWhatsapp}
                    onVerified={paymentGate.onVerified}
                    onUnavailable={paymentGate.onVerifyUnavailable}
                  />
                )}

                {!paymentGate.recovery && (
                  <>
                    <button type="button" onClick={paymentGate.onFallbackWhatsapp} className="w-full min-h-[44px] py-3 text-whatsapp font-black text-[10px] uppercase tracking-widest touch-manipulation flex items-center justify-center gap-2" data-testid="gate-fallback-whatsapp">
                      <MessageCircle size={13} /> Prefiro fechar pelo WhatsApp
                    </button>
                    <button type="button" onClick={paymentGate.onCancel} className="w-full min-h-[44px] py-1 text-zinc-500 font-black text-[10px] uppercase tracking-widest touch-manipulation">
                      Voltar
                    </button>
                  </>
                )}
              </div>
            ) : checkoutSuccess ? (
              <div className="text-center relative z-10 space-y-2 mt-2 animate-in">
                <div className="w-20 h-20 bg-flux/10 text-flux rounded-full flex items-center justify-center mx-auto mb-4 border border-flux/20"><CheckCircle2 size={40} /></div>
                <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Pedido Pronto!</h3>
                <div className="inline-block bg-gunmetal border border-white/10 rounded-xl px-4 py-2 mt-2 mb-4"><span className="text-[9px] text-zinc-500 uppercase font-black block">Código do Pedido</span><span className="text-flux font-black text-xl tracking-widest">#{checkoutOrderNumber}</span></div>
                {checkoutPaymentNotice ? (
                  <div className="flex items-start gap-2 text-left bg-amber-400/10 border border-amber-400/30 rounded-xl px-4 py-3 mb-4" data-testid="checkout-payment-notice">
                    <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
                    <p className="text-amber-200 text-[11px] font-bold leading-snug">{checkoutPaymentNotice}</p>
                  </div>
                ) : (
                  <p className="text-zinc-400 text-[10px] font-bold uppercase tracking-widest px-2 mb-6 text-center">Agora, envie no WhatsApp para validarmos seu envio e combinarmos o frete. Sua sacola fica guardada até você fechar esta tela.</p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (!whatsappLink) { showToast('Cadastre um número de WhatsApp válido no Master Control.', 'error'); return; }
                    window.open(whatsappLink, '_blank');
                  }}
                  className="w-full py-5 mt-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 flex justify-center items-center gap-2 touch-manipulation"
                >Enviar WhatsApp <Zap size={14} /></button>
                <button
                  type="button"
                  onClick={() => { if (onCloseModal) { onCloseModal(); return; } setShowLeadModal(false); if (onCloseSuccess) onCloseSuccess(); setCheckoutSuccess(false); }}
                  className="w-full min-h-[44px] py-3 mt-2 text-zinc-500 hover:text-white font-black text-[10px] uppercase tracking-widest transition-colors touch-manipulation"
                >Fechar</button>
              </div>
            ) : contactStep ? (
              /* Passo de contato do WhatsApp: só nome + WhatsApp, sem
                 senha e sem parede — aparece depois de escolher fechar
                 pelo WhatsApp e só quando ainda não temos os dados. */
              <div className="animate-in space-y-4" data-testid="contact-step">
                <div className="text-center space-y-1 mt-2">
                  <div className="w-14 h-14 bg-whatsapp text-zinc-950 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-xl"><MessageCircle size={24} /></div>
                  <h3 className="text-xl font-black uppercase text-white tracking-tighter">Finalizar pelo WhatsApp</h3>
                  <p className="text-zinc-400 text-[10px] font-bold uppercase">
                    Só seu nome e WhatsApp pra gente fechar o pedido na conversa.
                  </p>
                </div>
                {contactError && (
                  <p className="text-amber-300 text-[11px] font-bold bg-amber-400/10 border border-amber-400/30 rounded-xl px-4 py-3" data-testid="contact-error">
                    {contactError}
                  </p>
                )}
                <div className="space-y-3 text-left">
                  <div className="space-y-1"><label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">Nome Completo</label><input placeholder="Ex: João da Silva" disabled={isLoading} className="w-full p-3.5 bg-zinc-900 border border-white/5 rounded-xl text-[16px] font-bold text-white outline-none focus:border-white/30 shadow-inner client-input disabled:opacity-60" value={currentLead.name} onChange={e => setCurrentLead({ ...currentLead, name: e.target.value })} data-testid="contact-name" /></div>
                  <div className="space-y-1"><label className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">WhatsApp (Com DDD)</label><input placeholder="Ex: 34999999999" type="tel" disabled={isLoading} className="w-full p-3.5 bg-zinc-900 border border-white/5 rounded-xl text-[16px] font-bold text-white outline-none focus:border-white/30 shadow-inner client-input disabled:opacity-60" value={currentLead.phone} onChange={e => {
                    const ph = e.target.value.replace(/\D/g, '');
                    setCurrentLead({ ...currentLead, phone: ph });
                    // Capturou contato: identifica o lead e liga todo o histórico anônimo ao telefone
                    if (ph.length >= 10) { setKnownLead(ph, currentLead.name); emitSignal('telefone_informado', { phone: ph, name: currentLead.name, cart: cartSnapshot(cart) }); }
                  }} onKeyDown={e => { if (e.key === 'Enter' && onContactSubmit) onContactSubmit(); }} data-testid="contact-phone" /></div>
                  <button type="button" onClick={onContactSubmit} disabled={isLoading} className="w-full min-h-[44px] py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60" data-testid="contact-submit">
                    {isLoading ? 'Processando...' : 'Continuar pro WhatsApp'}
                  </button>
                  <button type="button" onClick={onContactCancel} className="w-full min-h-[44px] py-1 text-zinc-500 font-black text-[10px] uppercase tracking-widest touch-manipulation" data-testid="contact-back">
                    Voltar
                  </button>
                </div>
              </div>
            ) : (
              <div className="animate-in">
                <div className="text-center relative z-10 space-y-2 mt-2">
                  <div className="w-14 h-14 bg-white text-zinc-950 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-xl"><ShieldCheck size={26} /></div>
                  <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Finalizar Pedido</h3>
                  <p className="text-zinc-400 text-[10px] font-bold uppercase">Escolhe como fechar.</p>
                </div>
                <div className="space-y-3 relative z-10 text-left pt-5">
                  <p className="text-[9px] font-black uppercase text-zinc-500 px-2 tracking-widest">Como você quer fechar?</p>
                  {opcoes.map((opcao) => (
                    <button
                      key={opcao.mode}
                      type="button"
                      data-testid={opcao.testId}
                      onClick={() => handleFinalize(opcao.mode)}
                      disabled={isLoading}
                      className={`w-full flex items-center gap-3 text-left rounded-2xl border p-4 active:scale-[0.98] transition touch-manipulation disabled:opacity-60 ${opcao.className}`}
                    >
                      {opcao.icon}
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-2 flex-wrap">
                          <span className="text-white font-black text-[13px] uppercase tracking-wide leading-tight">{isLoading && finalizeMode === opcao.mode ? opcao.carregando : opcao.titulo}</span>
                          {opcao.badge && <span className="bg-[#32bcad] text-zinc-950 text-[9px] font-black uppercase tracking-widest rounded-full px-2 py-0.5">{opcao.badge}</span>}
                        </span>
                        <span className="block text-zinc-400 text-[10px] font-bold mt-0.5 leading-snug">{opcao.sub}</span>
                      </span>
                      <span className="text-right shrink-0">
                        <span className="block text-white font-black text-[15px] tracking-tight">{formatBRL(opcao.preco)}</span>
                        <span className="block text-zinc-500 text-[9px] font-bold uppercase tracking-widest">{opcao.precoSub}</span>
                      </span>
                    </button>
                  ))}

                  <p className="text-zinc-500 text-[10px] font-bold leading-snug px-1 pt-1">Pagamento online é pra retirada na loja. Quer entrega? Fecha pelo WhatsApp que a gente combina o frete.</p>
                </div>
                <p className="text-[8px] font-bold uppercase tracking-widest text-zinc-600 flex items-center justify-center gap-1 opacity-70 mt-5"><Lock size={10} /> Ambiente 100% Seguro</p>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default LeadModalOverlay;
