import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, MessageCircle, RefreshCw } from 'lucide-react';
import { confirmPhoneVerification, startPhoneVerification } from '../lib/account';
import { formatPhoneBR } from '../lib/phone';

// Passo "confirmar meu número": a LOJA envia um código de 6 dígitos pro
// WhatsApp do cliente e ele DIGITA aqui. Fora da janela de 24h da Meta
// a loja não pode mandar texto livre — a tela diz isso sem beco: chamar
// a loja no WhatsApp abre a janela (e fecha a compra por lá também).
// Backend ainda sem a migration/função nova (verification_not_configured)
// chama onUnavailable: quem chamou decide o fallback honesto.
const VerifyPhoneStep = ({ accountToken, phone, storeWhatsapp, onVerified, onUnavailable }) => {
  const [fase, setFase] = useState('enviando'); // enviando | digitar | janela-fechada | erro
  const [codigo, setCodigo] = useState('');
  const [erro, setErro] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const [expiresAt, setExpiresAt] = useState(null);
  const [cooldownAte, setCooldownAte] = useState(0);
  const [agora, setAgora] = useState(Date.now());
  const vivoRef = useRef(true);
  const inputRef = useRef(null);

  const enviar = useCallback(async () => {
    setFase((f) => (f === 'digitar' ? f : 'enviando'));
    setErro(null);
    try {
      const data = await startPhoneVerification(accountToken);
      if (!vivoRef.current) return;
      if (data?.already_verified) {
        onVerified?.(data);
        return;
      }
      setCodigo('');
      setExpiresAt(data.expires_at);
      setCooldownAte(Date.now() + 60_000);
      setFase('digitar');
      setTimeout(() => inputRef.current?.focus(), 60);
    } catch (e) {
      if (!vivoRef.current) return;
      if (e?.code === 'verification_not_configured' || e?.status === 503 || e?.status === 400) {
        onUnavailable?.(e);
        return;
      }
      if (e?.code === 'window_closed') {
        setFase('janela-fechada');
        return;
      }
      if (e?.code === 'cooldown') {
        // O código anterior continua vivo no WhatsApp dele.
        setCooldownAte(Date.now() + (e.retry_after_seconds || 60) * 1000);
        setFase('digitar');
        setErro(e.message);
        return;
      }
      setErro(e?.message || 'Não consegui enviar o código. Tenta de novo.');
      setFase((f) => (f === 'digitar' ? f : 'erro'));
    }
  }, [accountToken, onUnavailable, onVerified]);

  useEffect(() => {
    vivoRef.current = true;
    enviar();
    return () => { vivoRef.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const confirmar = useCallback(async (valor) => {
    const digitos = String(valor ?? '').replace(/\D/g, '');
    if (digitos.length !== 6 || confirmando) return;
    setConfirmando(true);
    setErro(null);
    try {
      const data = await confirmPhoneVerification(accountToken, digitos);
      if (!vivoRef.current) return;
      onVerified?.(data);
    } catch (e) {
      if (!vivoRef.current) return;
      setCodigo('');
      if (['expired', 'already_used', 'invalidated', 'no_pending_code', 'too_many_attempts'].includes(e?.code)) {
        setExpiresAt(new Date(0).toISOString()); // código morto: só reenviando
        setCooldownAte(0);
      }
      setErro(e?.message || 'Não consegui confirmar. Tenta de novo.');
      setTimeout(() => inputRef.current?.focus(), 60);
    } finally {
      if (vivoRef.current) setConfirmando(false);
    }
  }, [accountToken, confirmando, onVerified]);

  const segundosExpira = expiresAt
    ? Math.max(0, Math.round((new Date(expiresAt).getTime() - agora) / 1000))
    : null;
  const expirado = segundosExpira !== null && segundosExpira <= 0;
  const cooldown = Math.max(0, Math.ceil((cooldownAte - agora) / 1000));
  const mmss = segundosExpira !== null
    ? `${Math.floor(segundosExpira / 60)}:${String(segundosExpira % 60).padStart(2, '0')}`
    : '';
  const loja = String(storeWhatsapp || '5534984148067').replace(/\D/g, '');
  const linkLoja = `https://wa.me/${loja}?text=${encodeURIComponent('Oi! Quero confirmar meu número pra pagar online no site da Fluxo.')}`;

  return (
    <div className="space-y-4" data-testid="verify-phone-step">
      <div className="text-center space-y-1">
        <p className="text-white font-black text-[13px] uppercase tracking-wide">Confirma seu número</p>
        <p className="text-zinc-400 text-[11px] font-bold leading-snug">
          Pra pagar online, a loja envia um código de 6 dígitos pro seu
          WhatsApp {formatPhoneBR(phone)} e você digita ele aqui.
          Vale por 10 minutos e só uma vez.
        </p>
      </div>

      {erro && (
        <p className="text-amber-300 text-[11px] font-bold bg-amber-400/10 border border-amber-400/30 rounded-xl px-4 py-3" data-testid="verify-error">
          {erro}
        </p>
      )}

      {fase === 'enviando' && (
        <p className="flex items-center justify-center gap-2 text-zinc-400 text-[10px] font-bold uppercase tracking-widest py-4" data-testid="verify-sending">
          <span className="w-2 h-2 rounded-full bg-flux animate-pulse" />
          Enviando código pro seu WhatsApp...
        </p>
      )}

      {fase === 'digitar' && (
        <>
          <p className="text-center text-zinc-400 text-[11px] font-bold" data-testid="verify-sent-info">
            {expirado
              ? 'O código venceu. Pede um novo aqui embaixo.'
              : <>Código enviado! Digita os 6 dígitos — expira em <span className="text-white">{mmss}</span>.</>}
          </p>
          <input
            ref={inputRef}
            value={codigo}
            onChange={(e) => {
              const digitos = e.target.value.replace(/\D/g, '').slice(0, 6);
              setCodigo(digitos);
              if (digitos.length === 6) confirmar(digitos);
            }}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            disabled={confirmando || expirado}
            className="w-full py-4 bg-zinc-900 border border-white/10 rounded-2xl text-center text-[28px] font-black tracking-[0.35em] text-white placeholder:text-zinc-700 outline-none focus:border-flux/50 disabled:opacity-50 client-input"
            data-testid="verify-code-input"
            aria-label="Código de 6 dígitos recebido no WhatsApp"
          />
          <button
            type="button"
            onClick={() => confirmar(codigo)}
            disabled={confirmando || expirado || codigo.length !== 6}
            className="flex items-center justify-center gap-2 w-full py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-50"
            data-testid="verify-confirm-btn"
          >
            <CheckCircle2 size={15} /> {confirmando ? 'Confirmando...' : 'Confirmar código'}
          </button>
          <button
            type="button"
            onClick={enviar}
            disabled={cooldown > 0 || confirmando}
            className="flex items-center justify-center gap-2 w-full py-3 text-zinc-400 font-black text-[10px] uppercase tracking-widest touch-manipulation disabled:opacity-50"
            data-testid="verify-resend-btn"
          >
            <RefreshCw size={13} />
            {cooldown > 0 ? `Reenviar código em ${cooldown}s` : 'Não chegou — reenviar código'}
          </button>
        </>
      )}

      {fase === 'janela-fechada' && (
        <div className="space-y-3" data-testid="verify-window-closed">
          <p className="text-zinc-300 text-[11px] font-bold leading-snug bg-zinc-900 border border-white/10 rounded-xl px-4 py-3">
            Pra loja te mandar o código, vocês precisam ter conversado no
            WhatsApp nas últimas 24 horas. Chama a loja lá — isso abre a
            janela pro código e, se preferir, você já fecha sua compra
            pela conversa mesmo.
          </p>
          <a
            href={linkLoja}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 w-full py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
            data-testid="verify-open-whatsapp"
          >
            <MessageCircle size={15} /> Chamar a loja no WhatsApp
          </a>
          <button
            type="button"
            onClick={enviar}
            className="flex items-center justify-center gap-2 w-full py-3 text-zinc-400 font-black text-[10px] uppercase tracking-widest touch-manipulation"
            data-testid="verify-retry-btn"
          >
            <RefreshCw size={13} /> Já chamei — pedir o código de novo
          </button>
        </div>
      )}

      {fase === 'erro' && (
        <button
          type="button"
          onClick={enviar}
          className="flex items-center justify-center gap-2 w-full py-4 bg-white text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
          data-testid="verify-retry-btn"
        >
          <RefreshCw size={14} /> Tentar de novo
        </button>
      )}
    </div>
  );
};

export default VerifyPhoneStep;
