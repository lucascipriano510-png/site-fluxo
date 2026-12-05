// IDs canônicos que ligam feed, Pixel e CAPI ao catálogo Meta.
// SKUs únicos permanecem como item_group_id; colisões usam o ID interno do produto.
const isFeedProduct = (product) =>
  product &&
  product.is_kit !== true &&
  product.is_active !== false &&
  Boolean(product.image) &&
  Number(product.price || 0) > 0;

const productSizes = (product) =>
  (Array.isArray(product?.sizes) ? product.sizes : [])
    .map((entry) => String(typeof entry === "string" ? entry : (entry?.size ?? "")).trim())
    .filter(Boolean);

export function hasDuplicateMetaSku(product, catalogProducts = []) {
  const sku = String(product?.sku || "").trim();
  if (!sku) return false;
  return (
    (catalogProducts || []).filter(
      (candidate) => isFeedProduct(candidate) && String(candidate.sku || "").trim() === sku,
    ).length > 1
  );
}

// ID do grupo do produto (SKU único, ou ID interno quando o SKU colide).
export function getMetaCatalogId(product, catalogProducts = []) {
  if (!product) return "";
  const sku = String(product.sku || "").trim();
  if (sku && hasDuplicateMetaSku(product, catalogProducts)) {
    return String(product.id);
  }
  return sku || String(product.id);
}

// ID estável do item variante. Retorna o ID do grupo para produtos sem grade
// ou se o tamanho não existir no registro, evitando fabricar uma variante.
export function getMetaCatalogVariantId(product, size, catalogProducts = []) {
  const groupId = getMetaCatalogId(product, catalogProducts);
  if (!groupId) return "";
  const requestedSize = String(size || "").trim();
  if (!requestedSize) return groupId;
  const canonicalSize = productSizes(product).find(
    (candidate) => candidate.toLocaleLowerCase() === requestedSize.toLocaleLowerCase(),
  );
  if (!canonicalSize) return groupId;
  return `${groupId}__${encodeURIComponent(canonicalSize)}`;
}

// Eventos sem content_type incluem o ID do grupo e os IDs de variante. Assim,
// a Meta pode corresponder ao grupo do novo feed e ao ID-base do catálogo antigo.
export function getMetaCatalogEventData(items = [], catalogProducts = []) {
  const normalized = (Array.isArray(items) ? items : [])
    .map((item) => {
      const product =
        (catalogProducts || []).find((candidate) => String(candidate.id) === String(item?.id)) ||
        item;
      const groupId = getMetaCatalogId(product, catalogProducts);
      const variantId = getMetaCatalogVariantId(product, item?.size, catalogProducts) || groupId;
      return {
        groupId,
        variantId,
        quantity: Math.max(1, Number(item?.qty ?? item?.quantity ?? 1) || 1),
        itemPrice: Number(item?.price || 0),
      };
    })
    .filter((item) => item.groupId && item.variantId);

  return {
    content_ids: [...new Set(normalized.flatMap((item) => [item.groupId, item.variantId]))],
    contents: normalized.map((item) => ({
      id: item.variantId,
      quantity: item.quantity,
      item_price: item.itemPrice,
    })),
  };
}
