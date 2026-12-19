import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, MessageCircle, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { confirmVerifyLink, fetchVerifyLinkInfo } from '../lib/account';

// Landing do link de confirmação manual (?confirmar=TOKEN): a equipe
// mandou o link no WhatsApp do cliente; abrir NÃO confirma nada —
// primeiro mostra nome + telefone mascarado pra pessoa reconhecer, e
// só o toque em "Confirmar meu número" consome o link. Quem não criou
// conta na Fluxo ignora. Link inválido/expirado tem saída honesta:
// WhatsApp da loja ou fechar (URL limpa quem fecha, no App).
const ConfirmLinkOverlay = ({ linkToken, storeWhatsapp, viewportOverlayStyle, onClose, onConfirmed }) => {
  const [fase, setFase] = useState('carregando'); // carregando | info | sucesso | invalido | erro
  const [info, setInfo] = useState(null);
  const [erro, setErro] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const vivoRef = useRef(true);
  const buscouRef = useRef(null);

  const buscar = useCallback(async () => {
    if (!linkToken) return;
    const token = linkToken;
    setFase('carregando');
    setErro(null);
    try {
      const data = await fetchVerifyLinkInfo(token);
      if (!vivoRef.current || buscouRef.current !== token) return;
      if (!data?.valid) {
        setFase('invalido');
        return;
      }
      setInfo(data);
      setFase('info');
    } catch (e) {
      if (!vivoRef.current || buscouRef.current !== token) return;
      if (e?.status === 404 || e?.status === 410 || ['invalid_link', 'link_expired', 'expired', 'already_used'].includes(e?.code)) {
        setFase('invalido');
        return;
      }
      setErro('Não consegui conferir esse link agora. Confere sua conexão e tenta de novo.');
      setFase('erro');
    }
  }, [linkToken]);

  useEffect(() => {
    // Overlay fica montado no App mesmo fechado (linkToken null):
    // fechar não busca nada nem apaga o token já conferido.
    if (!linkToken) return undefined;
    vivoRef.current = true;
    if (buscouRef.current !== linkToken) {
      buscouRef.current = linkToken;
      buscar();
    }
    return () => { vivoRef.current = false; };
  }, [buscar, linkToken]);

  const confirmar = async () => {
    if (confirmando) return;
    setConfirmando(true);
    setErro(null);
    try {
      const data = await confirmVerifyLink(linkToken);
      if (!vivoRef.current) return;
      if (data?.verified === false) {
        setErro('Não consegui confirmar agora. Tenta de novo em instantes ou chama a loja no WhatsApp.');
        return;
      }
      setFase('sucesso');
      onConfirmed?.(data);
    } catch (e) {
      if (!vivoRef.current) return;
      if (e?.status === 404 || e?.status === 410 || ['invalid_link', 'link_expired', 'expired', 'already_used'].includes(e?.code)) {
        setFase('invalido');
        return;
      }
      const msg = String(e?.message || '').trim();
      setErro(msg && !/^[a-z_]+$/.test(msg)
        ? msg
        : 'Não consegui confirmar agora. Tenta de novo em instantes ou chama a loja no WhatsApp.');
    } finally {
      if (vivoRef.current) setConfirmando(false);
    }
  };

  const loja = String(storeWhatsapp || '5534984148067').replace(/\D/g, '');
  const linkLoja = `https://wa.me/${loja}?text=${encodeURIComponent('Oi! Recebi um link pra confirmar meu número no site da Fluxo e preciso de ajuda.')}`;
  const primeiroNome = String(info?.name || '').trim().split(/\s+/)[0] || '';
  const expiraLabel = (() => {
    if (!info?.expires_at) return null;
    const d = new Date(info.expires_at);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  })();

  return (
    <AnimatePresence>
      {linkToken && (
        <motion.div
          key="confirm-link"
          className="fixed inset-x-0 z-[220] bg-black/95 backdrop-blur-xl flex items-center justify-center p-4 overflow-hidden"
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
            data-testid="confirm-link-overlay"
            className="bg-zinc-950 w-full max-w-sm max-h-full overflow-y-auto rounded-[28px] p-6 space-y-5 shadow-2xl border border-white/10 relative"
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="absolute top-4 right-4 w-11 h-11 text-zinc-500 bg-zinc-900 rounded-full touch-manipulation z-10 flex items-center justify-center"
            >
              <X size={16} />
            </button>

            {fase === 'carregando' && (
              <div className="text-center space-y-3 mt-2" data-testid="confirm-link-loading">
                <div className="w-14 h-14 bg-white text-zinc-950 rounded-2xl flex items-center justify-center mx-auto shadow-xl"><ShieldCheck size={26} /></div>
                <h3 className="text-xl font-black uppercase text-white tracking-tighter">Confirmar número</h3>
                <p className="flex items-center justify-center gap-2 text-zinc-400 text-[10px] font-bold uppercase tracking-widest py-2">
                  <span className="w-2 h-2 rounded-full bg-flux animate-pulse" />
                  Conferindo seu link...
                </p>
              </div>
            )}

            {fase === 'info' && (
              <div className="space-y-4" data-testid="confirm-link-info">
                <div className="text-center space-y-2 mt-2">
                  <div className="w-14 h-14 bg-white text-zinc-950 rounded-2xl flex items-center justify-center mx-auto shadow-xl"><ShieldCheck size={26} /></div>
                  <h3 className="text-xl font-black uppercase text-white tracking-tighter break-words">
                    {primeiroNome ? `Oi, ${primeiroNome}!` : 'Confirmar número'}
                  </h3>
                  <p className="text-zinc-400 text-[11px] font-bold leading-snug">
                    Confirma que o WhatsApp{' '}
                    <span className="text-white break-all">{info?.phone_masked || 'deste link'}</span>{' '}
                    é seu pra liberar o pagamento online na Fluxo.
                  </p>
                  {expiraLabel && (
                    <p className="text-zinc-500 text-[10px] font-bold uppercase tracking-widest">Link vale até {expiraLabel}</p>
                  )}
                </div>

                {erro && (
                  <p className="text-amber-300 text-[11px] font-bold bg-amber-400/10 border border-amber-400/30 rounded-xl px-4 py-3" data-testid="confirm-link-error">
                    {erro}
                  </p>
                )}

                <button
                  type="button"
                  onClick={confirmar}
                  disabled={confirmando}
                  className="w-full min-h-[44px] py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60"
                  data-testid="confirm-link-confirm"
                >
                  {confirmando ? 'Confirmando...' : 'Confirmar meu número'}
                </button>
                <p className="text-zinc-500 text-[11px] font-bold leading-snug text-center px-1">
                  Se não foi você que criou conta na Fluxo, ignora este link — não confirma nada.
                </p>
              </div>
            )}

            {fase === 'sucesso' && (
              <div className="text-center space-y-3 mt-2" data-testid="confirm-link-success">
                <div className="w-20 h-20 bg-flux/10 text-flux rounded-full flex items-center justify-center mx-auto border border-flux/20"><CheckCircle2 size={40} /></div>
                <h3 className="text-2xl font-black uppercase text-white tracking-tighter">Número confirmado</h3>
                <p className="text-zinc-400 text-[11px] font-bold leading-snug px-2">
                  Volta pra sacola e paga online — seu número já está confirmado.
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full min-h-[44px] py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
                  data-testid="confirm-link-close"
                >
                  Fechar
                </button>
              </div>
            )}

            {(fase === 'invalido' || fase === 'erro') && (
              <div className="space-y-4" data-testid="confirm-link-invalid">
                <div className="text-center space-y-2 mt-2">
                  <div className="w-14 h-14 bg-amber-400/10 text-amber-400 rounded-2xl flex items-center justify-center mx-auto border border-amber-400/30"><AlertTriangle size={26} /></div>
                  <h3 className="text-xl font-black uppercase text-white tracking-tighter">
                    {fase === 'invalido' ? 'Esse link não vale mais' : 'Não consegui conferir'}
                  </h3>
                  <p className="text-zinc-400 text-[11px] font-bold leading-snug">
                    {fase === 'invalido'
                      ? 'Ele pode ter vencido ou já ter sido usado. Volta pra sacola e pede um link novo na hora de pagar, ou chama a loja no WhatsApp que a gente resolve na conversa.'
                      : (erro || 'Confere sua conexão e tenta de novo.')}
                  </p>
                </div>
                {fase === 'erro' && (
                  <button
                    type="button"
                    onClick={buscar}
                    className="flex items-center justify-center gap-2 w-full min-h-[44px] py-4 bg-white text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
                    data-testid="confirm-link-retry"
                  >
                    <RefreshCw size={14} /> Tentar de novo
                  </button>
                )}
                <a
                  href={linkLoja}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 w-full min-h-[44px] py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
                  data-testid="confirm-link-whatsapp"
                >
                  <MessageCircle size={15} /> Chamar a loja no WhatsApp
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full min-h-[44px] py-3 text-zinc-500 font-black text-[10px] uppercase tracking-widest touch-manipulation"
                  data-testid="confirm-link-close"
                >
                  Fechar
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default ConfirmLinkOverlay;
