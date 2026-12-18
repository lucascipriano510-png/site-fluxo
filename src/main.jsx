import React from "react";
import ReactDOM from "react-dom/client";

const normalizedPath = window.location.pathname.replace(/\/$/, "");
const isWhatsAppOnboardingRoute = normalizedPath === "/admin/conectar-whatsapp";
const isLiquidMetalLabRoute = normalizedPath === "/lab/liquid-metal";
const hasBootShell = document.documentElement.classList.contains("boot-shell-active");
const root = ReactDOM.createRoot(document.getElementById("root"));

function AppWithBootShellRelease({ Component }) {
  React.useLayoutEffect(() => {
    const html = document.documentElement;
    const shell = document.getElementById("boot-shell");
    if (!html.classList.contains("boot-shell-active")) return;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      // Dois frames com o App já pintado sob o shell: a troca é crossfade
      // entre réplica e site idênticos, nunca um salto de layout.
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        if (shell) {
          shell.setAttribute("aria-hidden", "true");
          shell.classList.add("boot-shell-exiting");
        }
        html.classList.remove("boot-shell-active");
        if (shell) window.setTimeout(() => shell.remove(), 220);
      }));
    };
    // Fonte trocando depois da revelação = texto pulando na frente do
    // cliente. Espera a fonte (teto 900ms pra nunca travar a loja).
    if (document.fonts && document.fonts.ready) {
      Promise.race([
        document.fonts.ready,
        new Promise((resolve) => window.setTimeout(resolve, 900)),
      ]).then(release).catch(release);
    } else release();
  }, []);
  return <Component />;
}

function startApp() {
  const viewPromise = isWhatsAppOnboardingRoute
    ? import("./components/AdminWhatsAppOnboarding.jsx")
    : isLiquidMetalLabRoute
      ? import("./components/LiquidMetalLab.jsx")
      : import("./App.jsx");

  Promise.all([viewPromise, import("./styles.css")])
    .then(([view]) => {
      const AppView = view.default;
      root.render(
        <React.StrictMode>
          <AppWithBootShellRelease Component={AppView} />
        </React.StrictMode>,
      );
    })
    .catch((error) => {
      console.error("[boot] falha ao carregar a loja:", error);
    });
}

function startAfterFirstPaint() {
  // Shell pintado (2 frames) -> bundle já. Esperar idle só atrasava a
  // interatividade sem ganho visual: o shell é réplica do site montado.
  if (window.requestAnimationFrame) {
    window.requestAnimationFrame(() => window.requestAnimationFrame(startApp));
  } else {
    window.setTimeout(startApp, 50);
  }
}

if (hasBootShell) startAfterFirstPaint();
else startApp();

// PWA seguro (passo 8): SW network-first, dado nunca em cache. Import
// dinâmico fora do caminho crítico; registro só após load+idle.
import("./lib/registerServiceWorker.js")
  .then((m) => m.registerServiceWorker())
  .catch(() => {});
