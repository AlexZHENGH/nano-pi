const stock = new Map([
	["KB-75", 7],
	["MOUSE-02", 0],
]);

/**
 * 从示例库存表读取 SKU 的可用数量。
 * @param sku 要查的商品编号。
 * @returns 可用件数，未登记的 SKU 按零库存处理。
 */
export function getStock(sku: string): number {
	return stock.get(sku) ?? 0;
}
