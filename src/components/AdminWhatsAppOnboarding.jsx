import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  CircleAlert,
  LoaderCircle,
  MessageCircle,
  ShieldCheck,
} from "lucide-react";
import { supabase } from "../lib/supabaseClient";

function StatusIcon({ status }) {
  if (status === "connected") return <CheckCircle2 size={20} aria-hidden="true" />;
  if (status === "error") return <CircleAlert size={20} aria-hidden="true" />;
  if (status === "waiting")
    return <LoaderCircle size={20} className="animate-spin" aria-hidden="true" />;
  return <MessageCircle size={20} aria-hidden="true" />;
}

export default function AdminWhatsAppOnboarding() {
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [systemUserToken, setSystemUserToken] = useState("");
  const [status, setStatus] = useState("idle");
  const [message, setMessage] = useState("Nenhuma conta do WhatsApp conectada por aqui.");
  const sendingRef = useRef(false);

  useEffect(() => {
    let active = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (active) setSession(data.session || null);
      })
      .finally(() => {
        if (active) setAuthReady(true);
      });
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) =>
      setSession(nextSession),
    );
    return () => {
      active = false;
      subscription?.subscription?.unsubscribe?.();
    };
  }, []);

  const connectWithSystemUserToken = async (event) => {
    event.preventDefault();
    if (!systemUserToken || sendingRef.current) return;
    sendingRef.current = true;
    setStatus("waiting");
    setMessage("Validando a conta e confirmando a inscrição do webhook na Meta…");
    try {
      const {
        data: { session: activeSession },
      } = await supabase.auth.getSession();
      if (!activeSession?.access_token)
        throw new Error("Sua sessão administrativa expirou. Entre novamente.");

      const response = await fetch("/api/meta/whatsapp/onboarding", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${activeSession.access_token}`,
        },
        body: JSON.stringify({
          system_user_access_token: systemUserToken,
          waba_id: "469734826223192",
          phone_number_id: "483242694878385",
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok)
        throw new Error(body.error || "Não foi possível validar e salvar a conexão.");

      setStatus("connected");
      const metaStatus = [body.platform_type, body.phone_status].filter(Boolean).join(" / ");
      const businessAppStatus = body.is_on_biz_app
        ? "Business App ativo"
        : "Business App não confirmado";
      setMessage(
        `Conexão salva e inscrição no WABA confirmada. ${businessAppStatus}. Nenhuma mensagem real foi enviada.${metaStatus ? ` Estado informado pela Meta: ${metaStatus}.` : ""}`,
      );
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Ocorreu um erro ao conectar.");
    } finally {
      setSystemUserToken("");
      sendingRef.current = false;
    }
  };

  const login = async (event) => {
    event.preventDefault();
    setLoginError("");
    setLoginLoading(true);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setLoginError("Não foi possível entrar com essas credenciais.");
    setLoginLoading(false);
  };

  const statusLabel = {
    idle: "Não conectado",
    waiting: "Validando com a Meta",
    connected: "Conectado",
    error: "Erro",
  }[status];

  if (!authReady) {
    return (
      <main className="min-h-dvh bg-zinc-950 text-zinc-100 grid place-items-center">
        <LoaderCircle className="animate-spin text-emerald-400" aria-label="Carregando" />
      </main>
    );
  }

  if (!session) {
    return (
      <main className="min-h-dvh bg-zinc-950 px-5 py-10 text-zinc-100 grid place-items-center">
        <section className="w-full max-w-md rounded-2xl bg-zinc-900 p-7 shadow-[0_8px_8px_rgba(0,0,0,0.25)]">
          <a
            href="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-300 hover:text-white"
          >
            <ChevronLeft size={16} /> Voltar à loja
          </a>
          <div className="mt-8 flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <ShieldCheck size={22} />
          </div>
          <h1 className="mt-4 text-2xl font-black tracking-tight">Conectar WhatsApp</h1>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            Área restrita da Fluxo. Entre com a mesma conta usada no painel administrativo.
          </p>
          <form className="mt-6 space-y-4" onSubmit={login}>
            <label className="block text-sm font-semibold">
              E-mail
              <input
                className="mt-1.5 w-full rounded-xl bg-zinc-950 px-4 py-3 text-base outline-none ring-1 ring-white/10 focus:ring-2 focus:ring-emerald-400"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="block text-sm font-semibold">
              Senha
              <input
                className="mt-1.5 w-full rounded-xl bg-zinc-950 px-4 py-3 text-base outline-none ring-1 ring-white/10 focus:ring-2 focus:ring-emerald-400"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {loginError && (
              <p className="text-sm text-red-300" role="alert">
                {loginError}
              </p>
            )}
            <button
              className="w-full rounded-xl bg-emerald-400 px-4 py-3 font-black text-zinc-950 transition-colors hover:bg-emerald-300 disabled:opacity-60"
              disabled={loginLoading}
              type="submit"
            >
              {loginLoading ? "Entrando…" : "Entrar na área administrativa"}
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-dvh bg-zinc-950 px-5 py-8 text-zinc-100 sm:py-12">
      <section className="mx-auto w-full max-w-2xl">
        <a
          href="/"
          className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-300 hover:text-white"
        >
          <ChevronLeft size={16} /> Voltar à loja
        </a>
        <div className="mt-8 border-b border-white/10 pb-7">
          <div className="flex items-center gap-3 text-emerald-400">
            <MessageCircle size={24} />
            <span className="text-sm font-bold">Administração</span>
          </div>
          <h1 className="mt-4 text-3xl font-black tracking-tight">Conectar WhatsApp da Fluxo</h1>
          <p className="mt-3 max-w-xl text-base leading-7 text-zinc-300">
            Conexão direta da Cloud API pelo System User da própria Fluxo. Esta tela não carrega o
            Facebook JSSDK e não depende do Configuration ID do Embedded Signup.
          </p>
        </div>

        <div className="mt-7">
          <div
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-bold ${status === "connected" ? "bg-emerald-500/15 text-emerald-300" : status === "error" ? "bg-red-500/15 text-red-200" : "bg-zinc-800 text-zinc-200"}`}
          >
            <StatusIcon status={status} />
            {statusLabel}
          </div>
          <p
            className="mt-3 max-w-lg text-sm leading-6 text-zinc-300"
            role="status"
            aria-live="polite"
          >
            {message}
          </p>
        </div>

        <form
          className="mt-8 rounded-2xl border border-white/10 bg-zinc-900/70 p-5"
          onSubmit={connectWithSystemUserToken}
        >
          <h2 className="text-lg font-bold">Conexão direta da Fluxo</h2>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            Cole o token do System User no campo protegido. O servidor valida o WABA, confirma que o
            número permanece conectado ao WhatsApp Business App, inscreve o app no webhook e salva o
            token cifrado na conexão existente do Supabase. Nenhuma mensagem real será enviada.
          </p>
          <label className="mt-4 block text-sm font-semibold" htmlFor="system-user-access-token">
            Token System User
          </label>
          <input
            id="system-user-access-token"
            name="system-user-access-token"
            type="password"
            autoComplete="off"
            spellCheck="false"
            value={systemUserToken}
            onChange={(event) => setSystemUserToken(event.target.value)}
            className="mt-2 w-full rounded-xl bg-zinc-950 px-4 py-3 font-mono text-sm outline-none ring-1 ring-white/10 focus:ring-2 focus:ring-emerald-400"
            placeholder="Cole o token copiado da Meta"
            required
          />
          <button
            type="submit"
            disabled={!systemUserToken || status === "waiting"}
            className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-400 px-5 font-black text-zinc-950 transition-colors hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Validar, inscrever e salvar conexão
          </button>
        </form>

        <div className="mt-10 border-t border-white/10 pt-5 text-sm leading-6 text-zinc-400">
          O token existe apenas temporariamente no campo de senha e é limpo após a tentativa. A
          conexão só fica ativa se a Meta confirmar o WABA, o estado do número e a inscrição do app.
          Esta etapa não registra, migra nem envia mensagens.
        </div>
      </section>
    </main>
  );
}
