import React from 'react';

// Camada de app (passo 7 atrito 18/12) — mecanismo ÚNICO de foco pra
// sacola/produto/menu, equivalente ao <dialog> nativo sem trocar a tag
// (a tag quebraria o layout/animação existentes: página em fluxo no
// mobile, AnimatePresence, dock fixo). O Esc NÃO mora aqui: quem fecha
// a camada do topo é o App, reusando a mesma ordem do botão voltar
// (backLayers) — assim zoom/guia de tamanho/lead acima do produto ou
// da sacola fecham antes, sem uma segunda pilha pra dessincronizar.
//
// Contrato da superfície:
//   - raiz com data-dialog-layer="<nome>" role="dialog" aria-modal="true"
//   - botão de fechar com data-dialog-autofocus (foco inicial nele,
//     nunca num input: abrir o menu não pode subir o teclado)
// Comportamento:
//   - ao abrir, guarda quem abriu e leva o foco pra dentro;
//   - Tab/Shift+Tab giram dentro da camada (wrap nas pontas); se o
//     foco se perdeu pro body (elemento desmontou), Tab puxa de volta;
//     foco legitimamente em outra camada acima (guia, lead) não é roubado;
//   - ao fechar, devolve o foco a quem abriu — elemento, ou o mesmo
//     data-testid se ele remontou (card do catálogo), ou o fallback.
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const visibleRoots = (name) =>
  [...document.querySelectorAll(`[data-dialog-layer="${name}"]`)]
    .filter((el) => el.getClientRects().length > 0);

const focusablesIn = (roots) =>
  roots.flatMap((r) => [...r.querySelectorAll(FOCUSABLE)])
    .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');

const tryFocus = (el) => {
  if (!el) return false;
  // Só desce pra dentro de container identificado (card do catálogo):
  // descer no body acharia o primeiro focável da página (a logo).
  const target = el.matches?.(FOCUSABLE)
    ? el
    : (el.dataset?.testid ? el.querySelector?.(FOCUSABLE) : null);
  if (!target) return false;
  target.focus({ preventScroll: true });
  return document.activeElement === target;
};

export function useDialogLayer(name, open, restoreFallbackSelector) {
  // Seletor de retorno lido na hora de fechar, sem re-disparar o efeito
  // quando ele muda com a camada aberta (produto -> relacionado).
  const fallbackRef = React.useRef(restoreFallbackSelector);
  // Null ao fechar (selectedProduct some no mesmo render) não apaga o
  // destino: vale o último seletor válido com a camada aberta.
  if (restoreFallbackSelector) fallbackRef.current = restoreFallbackSelector;
  React.useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const openerTestId = opener?.closest?.('[data-testid]')?.dataset?.testid || null;

    const focusTimer = setTimeout(() => {
      const roots = visibleRoots(name);
      const initial = roots.flatMap((r) => [...r.querySelectorAll('[data-dialog-autofocus]')])
        .find((el) => el.getClientRects().length > 0);
      if (!tryFocus(initial)) tryFocus(focusablesIn(roots)[0]);
    }, 70);

    const onKeyDown = (e) => {
      if (e.key !== 'Tab') return;
      const roots = visibleRoots(name);
      if (!roots.length) return;
      const items = focusablesIn(roots);
      if (!items.length) return;
      const active = document.activeElement;
      const inside = roots.some((r) => r.contains(active));
      if (!inside) {
        // Foco perdido (body): puxa pra dentro. Foco em outra camada
        // acima ou clicado fora de propósito: não rouba.
        if (active === document.body || !active) {
          e.preventDefault();
          tryFocus(e.shiftKey ? items[items.length - 1] : items[0]);
        }
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && active === first) { e.preventDefault(); tryFocus(last); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); tryFocus(first); }
    };
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown, true);
      // Devolve o foco a quem abriu. O catálogo remonta ao fechar o
      // produto (e a sacola pode ter vindo do toast que já morreu),
      // então tenta algumas vezes — mas só enquanto o foco estiver
      // perdido/dentro da camada que fechou, nunca roubando um toque novo.
      let tries = 0;
      const restore = () => {
        const active = document.activeElement;
        const lost = !active || active === document.body || !active.isConnected
          || visibleRoots(name).some((r) => r.contains(active));
        if (!lost) return;
        const byTestId = openerTestId
          ? document.querySelector(`[data-testid="${CSS.escape(openerTestId)}"]`)
          : null;
        const fallback = fallbackRef.current
          ? document.querySelector(fallbackRef.current)
          : null;
        const done = (opener?.isConnected && tryFocus(opener))
          || tryFocus(byTestId)
          || tryFocus(fallback);
        if (!done && tries++ < 6) setTimeout(restore, 160);
      };
      setTimeout(restore, 60);
    };
  }, [name, open]);
}
