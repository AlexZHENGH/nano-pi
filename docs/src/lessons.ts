/// <reference types="astro/client" />

/** 从课文读取首页和页底导航用的标题。 */
type LessonFrontmatter = {
	title: string;
};

const pages = import.meta.glob<LessonFrontmatter>("./pages/lessons/*.mdx", {
	import: "frontmatter",
});

/**
 * 按课程编号列出当前快照已有的课文，供首页和翻页导航共用。
 * @returns 按顺序排列的标题和链接。
 */
export async function getLessons() {
	// 在渲染时读取 frontmatter，课文与布局可以互相引用。
	const lessons = await Promise.all(
		Object.entries(pages).map(async ([path, readFrontmatter]) => {
			const { title } = await readFrontmatter();
			const slug = path.slice("./pages/lessons/".length, -".mdx".length);
			return { title, url: `${import.meta.env.BASE_URL}lessons/${slug}/` };
		}),
	);

	return lessons.sort((a, b) => a.url.localeCompare(b.url, "zh-CN", { numeric: true }));
}
