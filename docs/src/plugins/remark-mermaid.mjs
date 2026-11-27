/**
 * 深度遍历 mdast 语法树，把 ```mermaid 代码块转成供客户端渲染的容器。
 *
 * @param {any} node 当前遍历到的 mdast 节点。
 */
function walk(node) {
	if (!node || typeof node !== "object") {
		return;
	}

	if (node.type === "code" && node.lang === "mermaid") {
		// 改写节点类型以避免 Shiki 按普通代码高亮，同时保留原始图表文本给 Mermaid 解析。
		node.type = "mermaid";
		node.data = {
			...node.data,
			hName: "pre",
			hProperties: {
				className: ["mermaid"],
			},
			hChildren: [{ type: "text", value: node.value }],
		};
		return;
	}

	if (Array.isArray(node.children)) {
		for (const child of node.children) {
			walk(child);
		}
	}
}

/**
 * Remark 插件：将 Markdown 中的 Mermaid 代码块输出为 <pre class="mermaid">。
 *
 * @returns {(tree: any) => void} mdast 转换函数。
 */
export default function remarkMermaid() {
	return (tree) => {
		walk(tree);
	};
}
