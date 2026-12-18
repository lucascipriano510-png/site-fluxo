import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, MessageCircle, RefreshCw } from 'lucide-react';
import { fetchPhoneVerification, startPhoneVerification } from '../lib/account';
import { formatPhoneBR, whatsappConfirmLink } from '../lib/phone';

// Passo "confirmar meu número": gera o código, botão wa.me com o texto
// pronto e polling até o webhook marcar a conta como verificada.
// Quem envia é o cliente, do número dele — é a prova de posse, sem
// template Meta e sem custo. Backend ainda sem a migration/função nova
// (verification_not_configured) chama onUnavailable: quem chamou decide
// o fallback honesto (WhatsApp), nunca um beco.
const VerifyPhoneStep = ({ accountToken, phone, storeWhatsapp, onVerified, onUnavailable }) => {
  const [code, setCode] = useState(null);
  const [expiresAt, setExpiresAt] = useState(null);
  const [erro, setErro] = useState(null);
  const [gerando, setGerando] = useState(false);
  const [aguardando, setAguardando] = useState(false);
  const [segundos, setSegundos] = useState(null);
  const vivoRef = useRef(true);

  const gerar = useCallback(async () => {
    setGerando(true);
    setErro(null);
    try {
      const data = await startPhoneVerification(accountToken);
      if (!vivoRef.current) return;
      if (data?.already_verified) {
        onVerified?.(data);
        return;
      }
      setCode(data.code);
      setExpiresAt(data.expires_at);
      setAguardando(true);
    } catch (e) {
      if (!vivoRef.current) return;
      if (e?.code === 'verification_not_configured' || e?.status === 503) {
        onUnavailable?.(e);
        return;
      }
      setErro(e?.message || 'Não consegui gerar o código. Tenta de novo.');
    } finally {
      if (vivoRef.current) setGerando(false);
    }
  }, [accountToken, onUnavailable, onVerified]);

  useEffect(() => {
    vivoRef.current = true;
    gerar();
    return () => { vivoRef.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Polling curto enquanto o código vive: o cliente sai pro WhatsApp,
  // envia, e ao voltar a tela já destravou sozinha.
  useEffect(() => {
    if (!aguardando || !code) return undefined;
    let parado = false;
    const checar = async () => {
      try {
        const data = await fetchPhoneVerification(accountToken);
        if (!parado && data?.verified) {
          setAguardando(false);
          onVerified?.(data);
        }
      } catch { /* rede piscou: próximo tick tenta de novo */ }
    };
    const t = setInterval(checar, 2500);
    return () => { parado = true; clearInterval(t); };
  }, [aguardando, code, accountToken, onVerified]);

  useEffect(() => {
    if (!expiresAt) return undefined;
    const tick = () => setSegundos(Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [expiresAt]);

  const expirado = segundos !== null && segundos <= 0;
  const mmss = segundos !== null
    ? `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`
    : '';

  return (
    <div className="space-y-4" data-testid="verify-phone-step">
      <div className="text-center space-y-1">
        <p className="text-white font-black text-[13px] uppercase tracking-wide">Confirma seu número</p>
        <p className="text-zinc-400 text-[11px] font-bold leading-snug">
          Pra pagar online, confirma que o WhatsApp {formatPhoneBR(phone)} é seu:
          toca no botão, envia a mensagem pronta pra loja e volta aqui.
          Vale por 10 minutos e só uma vez.
        </p>
      </div>

      {erro && (
        <p className="text-amber-300 text-[11px] font-bold bg-amber-400/10 border border-amber-400/30 rounded-xl px-4 py-3" data-testid="verify-error">
          {erro}
        </p>
      )}

      {code && !expirado && (
        <>
          <div className="rounded-2xl border-2 border-dashed border-white/15 bg-zinc-900 p-4 text-center">
            <p className="text-[9px] font-black uppercase tracking-[0.2em] text-zinc-500">Seu código</p>
            <p className="text-xl font-black tracking-[0.12em] text-white" data-testid="verify-code">FLUXO-{code}</p>
            <p className="text-[10px] font-bold text-zinc-500 mt-1">expira em {mmss}</p>
          </div>
          <a
            href={whatsappConfirmLink(storeWhatsapp, code)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 w-full py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
            data-testid="verify-whatsapp-btn"
          >
            <MessageCircle size={15} /> Enviar confirmação no WhatsApp
          </a>
          <p className="flex items-center justify-center gap-2 text-zinc-500 text-[10px] font-bold uppercase tracking-widest" data-testid="verify-waiting">
            <span className="w-2 h-2 rounded-full bg-flux animate-pulse" />
            Aguardando sua mensagem...
          </p>
        </>
      )}

      {(expirado || (!code && !gerando)) && (
        <button
          type="button"
          onClick={gerar}
          disabled={gerando}
          className="flex items-center justify-center gap-2 w-full py-4 bg-white text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60"
          data-testid="verify-regenerate-btn"
        >
          <RefreshCw size={14} /> {gerando ? 'Gerando...' : expirado ? 'Código venceu — gerar outro' : 'Gerar código'}
        </button>
      )}
      {gerando && !code && (
        <p className="text-center text-zinc-500 text-[10px] font-bold uppercase tracking-widest">Gerando seu código...</p>
      )}
      <p className="flex items-center justify-center gap-1.5 text-center text-zinc-600 text-[9px] font-bold uppercase tracking-widest">
        <CheckCircle2 size={11} /> Sem custo, sem SMS — a mensagem sai do seu número
      </p>
    </div>
  );
};

export default VerifyPhoneStep;
