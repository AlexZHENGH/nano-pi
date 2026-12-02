import { type Component, Container } from "../component.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";

/**
 * `VStack` 单个子项的弹性伸缩配置（语义对标 CSS Flexbox 主轴属性）。
 * 与官方 `@earendil-works/pi-tui` 的 `StackEntryOptions` 相比：省略了按视口动态显隐的 `visible?: (viewport) => boolean`。
 */
export type StackEntryOptions = {
	/** 初始高度：`"auto"` 表示取子组件自然渲染高度，数字表示固定初始行数。 */
	basis?: number | "auto";
	/** 视口有剩余空间时的拉伸权重（默认 `0`）。 */
	grow?: number;
	/** 视口空间不足时的收缩权重（默认 `0`）。 */
	shrink?: number;
	/** 分配高度的下限（默认 `0`）。 */
	minSize?: number;
	/** 分配高度的上限（默认无上限）。 */
	maxSize?: number;
};

/** 带布局配置的 `VStack` 子项。 */
export type StackEntry = StackEntryOptions & {
	component: Component;
};

/** `VStack` 构造参数允许直接传 `Component`，或传带弹性配置的 `StackEntry`。 */
export type StackChild = Component | StackEntry;

/**
 * `VStack` 容器选项。
 * 与官方 `@earendil-works/pi-tui` 的 `StackOptions` 相比：省略了交叉轴对齐 `align`，所有子项默认按整行宽度铺满（等价于 `"stretch"`）。
 */
export type StackOptions = {
	/** 相邻子项之间的空行间隔，默认为 `0`。 */
	gap?: number;
};

function isStackEntry(child: StackChild): child is StackEntry {
	return "component" in child;
}

/**
 * 纵向弹性高度分配算法：
 * 扣除相邻子项之间的 `gap` 后，按 `basis` / `grow` / `shrink` / `minSize` / `maxSize`
 * 计算每个子项在 `availableHeight` 内最终分配到的整数行数。
 */
export function allocateStackSizes(
	entries: readonly StackEntry[],
	intrinsicSizes: readonly number[],
	availableHeight: number,
	gap: number,
): number[] {
	// 1. 若 entries 为空直接返回 []；计算总间隔 totalGap = gap * Math.max(0, entries.length - 1)
	//    与可分配净高度 budget = Math.max(0, availableHeight - totalGap)。
	if (entries.length === 0) return [];
	const totalGap = gap * Math.max(0, entries.length - 1);
	const budget = Math.max(0, Math.floor(availableHeight) - totalGap);

	// 2. 为每个子项计算初始高度 sizes[i]：
	//    - basis 为有限数字时取 Math.max(0, Math.floor(basis))，否则取 intrinsicSizes[i]；
	//    - 用 [minSize ?? 0, maxSize ?? Infinity] 钳位。
	const minSizes = entries.map((e) => Math.max(0, Math.floor(e.minSize ?? 0)));
	const maxSizes = entries.map((e) =>
		e.maxSize === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(e.maxSize)),
	);
	const sizes = entries.map((entry, i) => {
		const base =
			typeof entry.basis === "number" && Number.isFinite(entry.basis)
				? Math.max(0, Math.floor(entry.basis))
				: Math.max(0, Math.floor(intrinsicSizes[i] ?? 0));
		return Math.max(minSizes[i], Math.min(maxSizes[i], base));
	});

	// 3. 计算剩余高度 remaining = budget - sum(sizes)：
	//    - 若 remaining > 0：按 grow > 0 的权重把剩余行分配给未达 maxSize 的子项（注意整数取整后余数逐项分摊，避免丢行）；
	//    - 若 remaining < 0：按 shrink > 0 的权重从高于 minSize 的子项中扣减超出部分（同样避免扣穿 minSize）。
	let remaining = budget - sizes.reduce((sum, n) => sum + n, 0);

	while (remaining > 0) {
		const growable = entries
			.map((e, i) => ({ index: i, weight: Math.max(0, e.grow ?? 0) }))
			.filter(({ index, weight }) => weight > 0 && sizes[index] < maxSizes[index]);
		if (growable.length === 0) break;

		const totalWeight = growable.reduce((sum, item) => sum + item.weight, 0);
		let distributed = 0;
		for (const { index, weight } of growable) {
			const share = Math.floor((remaining * weight) / totalWeight);
			const cap = maxSizes[index] - sizes[index];
			const delta = Math.min(share, cap);
			sizes[index] += delta;
			distributed += delta;
		}
		remaining -= distributed;

		// 处理整数除法余数：逐个加 1 直到余数分完或全部达到上限。
		if (distributed === 0 && remaining > 0) {
			let progressed = false;
			for (const { index } of growable) {
				if (remaining <= 0) break;
				if (sizes[index] < maxSizes[index]) {
					sizes[index] += 1;
					remaining -= 1;
					progressed = true;
				}
			}
			if (!progressed) break;
		}
	}

	while (remaining < 0) {
		const shrinkable = entries
			.map((e, i) => ({ index: i, weight: Math.max(0, e.shrink ?? 0) }))
			.filter(({ index, weight }) => weight > 0 && sizes[index] > minSizes[index]);
		if (shrinkable.length === 0) break;

		const deficit = -remaining;
		const totalWeight = shrinkable.reduce((sum, item) => sum + item.weight, 0);
		let reduced = 0;
		for (const { index, weight } of shrinkable) {
			const share = Math.floor((deficit * weight) / totalWeight);
			const room = sizes[index] - minSizes[index];
			const delta = Math.min(share, room);
			sizes[index] -= delta;
			reduced += delta;
		}
		remaining += reduced;

		if (reduced === 0 && remaining < 0) {
			let progressed = false;
			for (const { index } of shrinkable) {
				if (remaining >= 0) break;
				if (sizes[index] > minSizes[index]) {
					sizes[index] -= 1;
					remaining += 1;
					progressed = true;
				}
			}
			if (!progressed) break;
		}
	}

	// 4. 返回最终分配高度数组 sizes。
	return sizes;
}

/**
 * 纵向弹性布局容器：
 * 配合 `TuiAltScreen` 的 `renderViewport(width, height)` 协议，可将顶部标题与底部输入区固定在视口两端，
 * 将中间剩余高度全部分配给带 `grow: 1` 的 `ScrollView`。
 */
export class VStack extends Container {
	readonly entries: StackEntry[] = [];
	readonly gap: number;

	constructor(children: StackChild[] = [], options: StackOptions = {}) {
		super();
		this.gap = Math.max(0, Math.floor(options.gap ?? 0));
		for (const child of children) {
			if (isStackEntry(child)) {
				this.addChild(child.component, child);
			} else {
				this.addChild(child);
			}
		}
	}

	override addChild(component: Component, options: StackEntryOptions = {}): void {
		super.addChild(component);
		this.entries.push({ component, ...options });
	}

	override removeChild(component: Component): void {
		super.removeChild(component);
		const idx = this.entries.findIndex((entry) => entry.component === component);
		if (idx !== -1) this.entries.splice(idx, 1);
	}

	override clear(): void {
		super.clear();
		this.entries.length = 0;
	}

	/** 按全屏视口宽高排版，返回严格等于 `height` 行的视口数组。 */
	renderViewport(width: number, height: number): string[] {
		if (height <= 0) return [];
		if (this.entries.length === 0) {
			return Array.from({ length: height }, () => "");
		}

		// 先测量不需要弹性伸缩或 basis === "auto" 的子项自然高度，供高度分配算法使用。
		const preRendered: (string[] | undefined)[] = this.entries.map((entry) => {
			if (typeof entry.basis === "number") return undefined;
			return entry.component.render(width);
		});
		const intrinsicSizes = preRendered.map((lines) => lines?.length ?? 0);
		const allocated = allocateStackSizes(this.entries, intrinsicSizes, height, this.gap);

		const result: string[] = [];
		for (let i = 0; i < this.entries.length; i += 1) {
			if (i > 0 && this.gap > 0) {
				for (let g = 0; g < this.gap; g += 1) {
					result.push("");
				}
			}
			const entryHeight = allocated[i];
			if (entryHeight <= 0) continue;

			const comp = this.entries[i].component;
			const rawLines = comp.renderViewport
				? comp.renderViewport(width, entryHeight)
				: (preRendered[i] ?? comp.render(width));

			// 严格按分配高度裁切或补空行，确保子项不会挤占兄弟组件的视口空间。
			for (let r = 0; r < entryHeight; r += 1) {
				const line = rawLines[r] ?? "";
				result.push(visibleWidth(line) > width ? truncateToWidth(line, width) : line);
			}
		}

		while (result.length < height) result.push("");
		return result.slice(0, height);
	}
}
