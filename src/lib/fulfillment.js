// =====================================================================
// FLUXO OUTLET — Etapas do pedido depois do pagamento (fulfillment)
//
// Contrato com o backend: orders/status retornam payment_status,
// payment_method, payment_amount, paid_at e fulfillment_status ∈
// recebido | separado | pronto_retirada | enviado | entregue
// (null = aguardando pagamento), com separated_at, ready_at,
// shipped_at e delivered_at.
//
// São 4 posições visuais pro cliente: pronto_retirada e enviado
// ocupam a MESMA posição (2) — o rótulo muda conforme o valor real.
// Nunca afirmar etapa que ainda não aconteceu: recebido ≠ separado.
// =====================================================================

export const FULFILLMENT_STAGES = [
  {
    id: 'recebido',
    position: 0,
    label: 'Recebido',
    customerLabel: 'Pedido recebido',
    shortLabel: 'Recebido',
    descricao: 'A loja vai separar suas peças e te avisar no WhatsApp quando estiver pronto.',
    dateField: 'paid_at',
  },
  {
    id: 'separado',
    position: 1,
    label: 'Separado',
    customerLabel: 'Separado',
    shortLabel: 'Separado',
    descricao: 'Suas peças já foram separadas na loja.',
    dateField: 'separated_at',
  },
  {
    id: 'pronto_retirada',
    position: 2,
    label: 'Pronto pra retirada',
    customerLabel: 'Pronto pra retirada',
    shortLabel: 'Pronto',
    descricao: 'É só passar na loja pra retirar seu pedido.',
    dateField: 'ready_at',
  },
  {
    id: 'enviado',
    position: 2,
    label: 'Enviado',
    customerLabel: 'Enviado',
    shortLabel: 'Enviado',
    descricao: 'Seu pedido saiu pra entrega.',
    dateField: 'shipped_at',
  },
  {
    id: 'entregue',
    position: 3,
    label: 'Entregue',
    customerLabel: 'Entregue',
    shortLabel: 'Entregue',
    descricao: 'Pedido entregue. Obrigado pela compra!',
    dateField: 'delivered_at',
  },
];

const STAGE_BY_ID = Object.fromEntries(FULFILLMENT_STAGES.map((s) => [s.id, s]));

// Posição visual (0–3) da etapa; null/desconhecido = -1 (aguardando).
export const stageIndex = (status) => STAGE_BY_ID[status]?.position ?? -1;

// Pedido pago: paid_at é a prova; payment_status aprovado e o `paid`
// do recibo (fetchPaymentStatus) também contam.
export const isPaidOrder = (order) => Boolean(
  order && (order.paid_at || order.paid === true || ['approved', 'paid'].includes(order.payment_status)),
);

// Etapa efetiva pra exibição: pago sem fulfillment_status ainda é
// "recebido" (aguardando separação) — nunca esconder atrás de um
// status genérico tipo CONCLUÍDO.
export const effectiveFulfillmentStatus = (order) =>
  (STAGE_BY_ID[order?.fulfillment_status] ? order.fulfillment_status : null)
  || (isPaidOrder(order) ? 'recebido' : null);

// Rótulo pro cliente. `order` opcional refina a última etapa:
// quem retirou na loja lê "Retirado", quem recebeu em casa, "Entregue".
export const fulfillmentLabel = (status, order) => {
  if (!STAGE_BY_ID[status]) return 'Aguardando pagamento';
  if (status === 'entregue' && order?.ready_at && !order?.shipped_at) return 'Retirado';
  return STAGE_BY_ID[status].customerLabel;
};

// As 4 etapas visuais do cliente já resolvidas pro pedido: rótulo da
// posição 2 conforme pronto_retirada/enviado (antes de chegar lá, o
// rótulo neutro é "Pronto / enviado"), estado done/current/upcoming
// e a data de cada etapa quando o backend já registrou.
export const customerStages = (order) => {
  const status = effectiveFulfillmentStatus(order);
  const current = stageIndex(status);
  const retirada = status === 'pronto_retirada'
    || (status === 'entregue' && order?.ready_at && !order?.shipped_at);
  const enviado = status === 'enviado'
    || (status === 'entregue' && order?.shipped_at);

  const visual = [
    STAGE_BY_ID.recebido,
    STAGE_BY_ID.separado,
    retirada ? STAGE_BY_ID.pronto_retirada : enviado ? STAGE_BY_ID.enviado : null,
    STAGE_BY_ID.entregue,
  ];

  return visual.map((stage, position) => {
    const base = stage || {
      id: 'pronto_ou_enviado',
      customerLabel: 'Pronto / enviado',
      shortLabel: 'Pronto',
      descricao: 'A loja avisa quando estiver pronto pra retirada ou a caminho.',
      dateField: null,
    };
    const label = position === 3
      ? fulfillmentLabel('entregue', order)
      : base.customerLabel;
    const at = base.dateField ? order?.[base.dateField] || null : null;
    return {
      id: base.id,
      position,
      label,
      shortLabel: position === 3 && label === 'Retirado' ? 'Retirado' : base.shortLabel,
      descricao: position === 3 && label === 'Retirado'
        ? 'Pedido retirado na loja. Obrigado pela compra!'
        : base.descricao,
      at,
      state: current < 0 ? 'upcoming' : position < current ? 'done' : position === current ? 'current' : 'upcoming',
    };
  });
};

// Texto honesto da etapa atual (badge/linha de status do cliente).
export const fulfillmentStatusText = (order) => {
  const status = effectiveFulfillmentStatus(order);
  if (!status) return 'Aguardando pagamento';
  if (status === 'recebido') return 'Aguardando separação';
  return fulfillmentLabel(status, order);
};
