const stock = new Map([
	["KB-75", 7],
	["MOUSE-02", 0],
]);

/**
 * 从示例库存表读取 SKU 的可用数量。
 * 与第 2 章的区别：未登记的 SKU 返回 `undefined`，由工具层决定抛出错误，
 * 以便演示 `pi-agent-core` 如何捕获异常并自动转为 `isError: true` 回传给模型。
 * @param sku 要查的商品编号。
 * @returns 可用件数；未登记的 SKU 返回 `undefined`。
 */
export function getStock(sku: string): number | undefined {
	return stock.get(sku);
}
