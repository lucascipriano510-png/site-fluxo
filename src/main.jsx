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
    if (shell) {
      shell.setAttribute("aria-hidden", "true");
      shell.classList.add("boot-shell-exiting");
    }
    html.classList.remove("boot-shell-active");
    if (shell) window.setTimeout(() => shell.remove(), 220);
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
  const startWhenIdle = () => {
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(startApp, { timeout: 1200 });
    } else {
      window.setTimeout(startApp, 300);
    }
  };

  if (window.requestAnimationFrame) {
    window.requestAnimationFrame(() => window.requestAnimationFrame(startWhenIdle));
  } else {
    window.setTimeout(startApp, 300);
  }
}

if (hasBootShell) startAfterFirstPaint();
else startApp();
