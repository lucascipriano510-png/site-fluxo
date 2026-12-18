import { Check } from 'lucide-react';
import { customerStages } from '../lib/fulfillment';

const formatStageDate = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

const Dot = ({ state, size = 22 }) => (
  <span
    aria-hidden="true"
    style={{ width: size, height: size }}
    className={`relative shrink-0 rounded-full flex items-center justify-center border ${
      state === 'done'
        ? 'bg-flux text-flux-ink border-flux'
        : state === 'current'
          ? 'bg-flux/15 text-flux border-flux'
          : 'bg-zinc-900 text-zinc-600 border-white/10'
    }`}
  >
    {state === 'done' ? (
      <Check size={size * 0.58} strokeWidth={3.5} />
    ) : (
      <span className={`rounded-full ${state === 'current' ? 'bg-flux animate-pulse' : 'bg-zinc-700'}`} style={{ width: size * 0.34, height: size * 0.34 }} />
    )}
  </span>
);

// Timeline das etapas do pedido pago. `full` = recibo (vertical, com
// descrição da etapa atual e datas); `compact` = Meus Pedidos
// (horizontal, só marcos). Etapa futura nunca ganha data nem check.
const FulfillmentTimeline = ({ order, variant = 'full' }) => {
  const stages = customerStages(order);

  if (variant === 'compact') {
    return (
      <ol className="flex" aria-label="Etapas do pedido" data-testid="fulfillment-timeline-compact">
        {stages.map((stage, i) => (
          <li
            key={stage.id}
            aria-current={stage.state === 'current' ? 'step' : undefined}
            className="flex-1 min-w-0 flex flex-col items-center text-center relative"
          >
            {i > 0 && (
              <span
                aria-hidden="true"
                className={`absolute top-[9px] right-1/2 w-full h-[2px] -translate-y-1/2 ${stage.state === 'upcoming' ? 'bg-white/10' : 'bg-flux/70'}`}
              />
            )}
            <span className="relative z-10">
              <Dot state={stage.state} size={18} />
            </span>
            <span
              className={`mt-1.5 text-[8px] font-black uppercase tracking-wide leading-tight ${
                stage.state === 'current' ? 'text-flux' : stage.state === 'done' ? 'text-zinc-300' : 'text-zinc-600'
              }`}
            >
              {stage.shortLabel}
            </span>
          </li>
        ))}
      </ol>
    );
  }

  return (
    <ol className="space-y-0" aria-label="Etapas do pedido" data-testid="fulfillment-timeline">
      {stages.map((stage, i) => {
        const date = formatStageDate(stage.at);
        const last = i === stages.length - 1;
        return (
          <li
            key={stage.id}
            aria-current={stage.state === 'current' ? 'step' : undefined}
            className="flex gap-3"
          >
            <div className="flex flex-col items-center">
              <Dot state={stage.state} size={24} />
              {!last && (
                <span
                  aria-hidden="true"
                  className={`w-[2px] flex-1 min-h-[12px] my-1 rounded-full ${stage.state === 'done' ? 'bg-flux/70' : 'bg-white/10'}`}
                />
              )}
            </div>
            <div className={`flex-1 min-w-0 ${last ? 'pb-0' : 'pb-3'}`}>
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className={`text-[12px] font-black uppercase tracking-wide leading-tight ${
                    stage.state === 'current' ? 'text-white' : stage.state === 'done' ? 'text-zinc-200' : 'text-zinc-600'
                  }`}
                >
                  {stage.label}
                </span>
                {date && stage.state !== 'upcoming' && (
                  <span className="text-[10px] font-bold text-zinc-500 shrink-0">{date}</span>
                )}
              </div>
              {stage.state === 'current' && (
                <p className="text-[11px] font-bold text-zinc-400 leading-snug mt-0.5">{stage.descricao}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
};

export default FulfillmentTimeline;
