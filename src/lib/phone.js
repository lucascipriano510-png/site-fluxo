// Telefone canônico BR no navegador: DDD + número (11 dígitos com o 9,
// 10 no fixo). Espelho de server/phoneVerification.js — mudou lá, muda
// aqui. Conta, pedido e checkout comparam SEMPRE nesta forma; o 55 só
// aparece na hora de montar link wa.me.
export function canonicalPhoneBR(value) {
  let d = String(value ?? '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length === 10 && /^[6789]/.test(d.slice(2))) d = `${d.slice(0, 2)}9${d.slice(2)}`;
  return d;
}

export function isValidPhoneBR(value) {
  const d = canonicalPhoneBR(value);
  return d.length === 10 || d.length === 11;
}

export function phonesMatchBR(a, b) {
  const ca = canonicalPhoneBR(a);
  return !!ca && ca === canonicalPhoneBR(b);
}

// (34) 99999-8888 pra mostrar; nunca pra comparar/gravar.
export function formatPhoneBR(value) {
  const d = canonicalPhoneBR(value);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return String(value ?? '');
}

// Link wa.me da loja com texto pronto (verificação reversa: quem envia
// é o cliente, do número dele — é isso que prova a posse).
export function whatsappConfirmLink(storeWhatsapp, code) {
  const loja = String(storeWhatsapp || '5534984148067').replace(/\D/g, '');
  const texto = `Confirmar meu número: FLUXO-${String(code || '').toUpperCase()}`;
  return `https://wa.me/${loja}?text=${encodeURIComponent(texto)}`;
}
