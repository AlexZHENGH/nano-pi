import mdx from "@astrojs/mdx";
import solid from "@astrojs/solid-js";
import { defineConfig } from "astro/config";
import remarkCallouts from "./src/plugins/remark-callouts.mjs";
import remarkMermaid from "./src/plugins/remark-mermaid.mjs";

/** 预生成课程页，让 MDX 支持提示框、Mermaid 图表和 Solid.js 演示。 */
export default defineConfig({
	output: "static",
	integrations: [mdx({ remarkPlugins: [remarkCallouts, remarkMermaid] }), solid()],
});
