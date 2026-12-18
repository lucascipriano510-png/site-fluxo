import React from 'react';
import { Bell, ArrowLeft, LogOut } from 'lucide-react';
import { T, num } from './AdminUI';

// Cabeçalho do admin: identidade, data, pedidos novos, loja, sair.
// Sem relógio ao vivo, sem "online" pulsante — ferramenta, não enfeite.
const AdminHeader = ({ handleLogout, handleBackToStore, newOrdersCount = 0, onBell }) => {
  const date = new Date().toLocaleDateString('pt-BR', {
    weekday: 'short', day: '2-digit', month: 'short',
  }).replace(/\bde\b/g, 'de');
  const btn =
    'relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2';
  return (
    <div
      className="sticky top-0 z-50 flex items-center justify-between gap-3 border-b px-4 py-2.5 lg:px-6"
      style={{ background: 'rgba(9,9,11,0.92)', backdropFilter: 'blur(8px)', borderColor: T.border }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[13px] font-bold"
          style={{ background: T.text, color: '#09090B' }}
          aria-hidden="true"
        >
          F
        </div>
        <div className="min-w-0 leading-tight">
          <h2 className="truncate text-[14px] font-semibold" style={{ color: T.text }}>
            Fluxo Outlet <span className="font-normal" style={{ color: T.faint }}>· Admin</span>
          </h2>
          <p className="text-[12px]" style={{ color: T.faint }}>{date}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button onClick={onBell} className={btn} style={{ color: T.muted }} aria-label={`Pedidos novos${newOrdersCount ? `: ${newOrdersCount}` : ''}`}>
          <Bell size={17} />
          {newOrdersCount > 0 && (
            <span
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold"
              style={{ background: T.danger, color: '#1A0505', ...num }}
            >
              {newOrdersCount > 99 ? '99+' : newOrdersCount}
            </span>
          )}
        </button>
        <button
          onClick={handleBackToStore}
          className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ color: T.muted }}
          aria-label="Voltar para a loja"
          data-testid="admin-back-to-store"
        >
          <ArrowLeft size={16} />
          <span className="hidden sm:inline">Loja</span>
        </button>
        <button
          onClick={handleLogout}
          className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ color: T.muted }}
          aria-label="Sair"
        >
          <LogOut size={16} />
          <span className="hidden sm:inline">Sair</span>
        </button>
      </div>
    </div>
  );
};

export default AdminHeader;
