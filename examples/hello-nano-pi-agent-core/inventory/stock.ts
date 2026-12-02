/** 本地内存库存表（SKU -> 可用件数）。 */
const STOCK_TABLE: Record<string, number> = {
	"KB-75": 12,
	"MOUSE-02": 0,
	"MONITOR-27": 4,
};

/**
 * 按 SKU 查询商品库存。
 * @param sku 商品编号，例如 `KB-75`。
 * @returns 可用件数；未登记的商品返回 `undefined`。
 */
export function lookupStock(sku: string): number | undefined {
	return STOCK_TABLE[sku];
}
