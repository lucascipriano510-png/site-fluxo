import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Link2, MessageCircle, RefreshCw } from 'lucide-react';
import { confirmPhoneVerification, fetchManualVerificationStatus, requestManualVerification, startPhoneVerification } from '../lib/account';
import { formatPhoneBR } from '../lib/phone';

// Passo "confirmar meu número": a LOJA envia um código de 6 dígitos pro
// WhatsApp do cliente e ele DIGITA aqui. Fora da janela de 24h da Meta
// a loja não pode mandar texto livre — aí o caminho principal é pedir o
// LINK de confirmação (a equipe manda no WhatsApp dele, ele confirma
// pelo link e esta tela percebe sozinha via polling). Chamar a loja no
// WhatsApp continua como alternativa: abre a janela pro código.
// Backend ainda sem a migration/função nova (verification_not_configured)
// chama onUnavailable: quem chamou decide o fallback honesto.
const VerifyPhoneStep = ({ accountToken, phone, storeWhatsapp, onVerified, onUnavailable }) => {
  const [fase, setFase] = useState('enviando'); // enviando | digitar | janela-fechada | manual-aguardando | erro
  const [codigo, setCodigo] = useState('');
  const [erro, setErro] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const [pedindoLink, setPedindoLink] = useState(false);
  const [expiresAt, setExpiresAt] = useState(null);
  const [cooldownAte, setCooldownAte] = useState(0);
  const [agora, setAgora] = useState(Date.now());
  const vivoRef = useRef(true);
  const inputRef = useRef(null);
  // onVerified muda de identidade a cada render do App (marquee etc.):
  // o polling lê do ref pra não resetar o intervalo de 5s toda hora.
  const onVerifiedRef = useRef(onVerified);
  onVerifiedRef.current = onVerified;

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

  // Link manual: registra o pedido pra equipe mandar o link no
  // WhatsApp do cliente. Erro aqui NÃO é beco: fica na janela-fechada
  // com as alternativas (chamar a loja / pedir código) visíveis.
  const pedirLinkManual = useCallback(async () => {
    if (pedindoLink) return;
    setPedindoLink(true);
    setErro(null);
    try {
      const data = await requestManualVerification(accountToken);
      if (!vivoRef.current) return;
      if (data?.verified || data?.already_verified) {
        onVerified?.(data);
        return;
      }
      setFase('manual-aguardando');
    } catch (e) {
      if (!vivoRef.current) return;
      const msg = String(e?.message || '').trim();
      setErro(msg && !/^[a-z_]+$/.test(msg)
        ? msg
        : 'Não consegui registrar o pedido do link agora. Chama a loja no WhatsApp aqui embaixo que a gente confirma seu número na conversa.');
    } finally {
      if (vivoRef.current) setPedindoLink(false);
    }
  }, [accountToken, onVerified, pedindoLink]);

  // Aguardando o link: consulta a cada 5s. Confirmou pelo link (em
  // qualquer aparelho), esta tela retoma sozinha. Falha de rede no
  // polling é silenciosa — tenta de novo no próximo ciclo.
  useEffect(() => {
    if (fase !== 'manual-aguardando') return undefined;
    let consultando = false;
    const consultar = async () => {
      if (consultando) return;
      consultando = true;
      try {
        const data = await fetchManualVerificationStatus(accountToken);
        if (!vivoRef.current) return;
        if (data?.verified) {
          onVerifiedRef.current?.(data);
          return;
        }
        if (['cancelled', 'canceled', 'expired', 'rejected'].includes(String(data?.status || '').toLowerCase())) {
          setErro('Esse pedido de link não vale mais. Pede um novo aqui embaixo ou chama a loja no WhatsApp.');
          setFase('janela-fechada');
        }
      } catch { /* blip de rede: próximo ciclo tenta de novo */ }
      finally { consultando = false; }
    };
    const t = setInterval(consultar, 5000);
    return () => clearInterval(t);
  }, [fase, accountToken]);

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
          {fase === 'janela-fechada' || fase === 'manual-aguardando' ? (
            <>Pra pagar online, confirma que o WhatsApp {formatPhoneBR(phone)} é seu.</>
          ) : (
            <>
              Pra pagar online, a loja envia um código de 6 dígitos pro seu
              WhatsApp {formatPhoneBR(phone)} e você digita ele aqui.
              Vale por 10 minutos e só uma vez.
            </>
          )}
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
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-3 text-zinc-400 font-black text-[10px] uppercase tracking-widest touch-manipulation disabled:opacity-50"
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
            WhatsApp nas últimas 24 horas. Sem conversa recente, pede o
            link de confirmação: a equipe manda ele no seu WhatsApp e
            você confirma por lá, sem sair da compra.
          </p>
          <button
            type="button"
            onClick={pedirLinkManual}
            disabled={pedindoLink}
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-4 bg-flux text-flux-ink rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation disabled:opacity-60"
            data-testid="verify-manual-request"
          >
            <Link2 size={15} /> {pedindoLink ? 'Pedindo link...' : 'Pedir link de confirmação'}
          </button>
          <a
            href={linkLoja}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
            data-testid="verify-open-whatsapp"
          >
            <MessageCircle size={15} /> Chamar a loja no WhatsApp
          </a>
          <button
            type="button"
            onClick={enviar}
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-3 text-zinc-400 font-black text-[10px] uppercase tracking-widest touch-manipulation"
            data-testid="verify-retry-btn"
          >
            <RefreshCw size={13} /> Já chamei — pedir o código de novo
          </button>
        </div>
      )}

      {fase === 'manual-aguardando' && (
        <div className="space-y-3" data-testid="verify-manual-waiting">
          <div className="text-zinc-300 text-[11px] font-bold leading-snug bg-zinc-900 border border-white/10 rounded-xl px-4 py-3 space-y-2">
            <p>
              Pedido feito. A equipe vai te mandar um link de confirmação
              neste WhatsApp em horário da loja — abre o link e toca em
              confirmar.
            </p>
            <p className="text-zinc-400">
              Pode deixar esta tela aberta: assim que você confirmar pelo
              link, a gente continua daqui sozinho.
            </p>
          </div>
          <p className="flex items-center justify-center gap-2 text-zinc-400 text-[10px] font-bold uppercase tracking-widest py-1" data-testid="verify-manual-polling">
            <span className="w-2 h-2 rounded-full bg-flux animate-pulse" />
            Aguardando sua confirmação pelo link...
          </p>
          <a
            href={linkLoja}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-4 bg-whatsapp text-zinc-950 rounded-xl font-black text-[11px] uppercase tracking-widest active:scale-95 touch-manipulation"
            data-testid="verify-open-whatsapp"
          >
            <MessageCircle size={15} /> Chamar a loja no WhatsApp
          </a>
          <button
            type="button"
            onClick={enviar}
            className="flex items-center justify-center gap-2 w-full min-h-[44px] py-3 text-zinc-400 font-black text-[10px] uppercase tracking-widest touch-manipulation"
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
