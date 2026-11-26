/// <reference types="astro/client" />

/** 从课文读取首页和页底导航用的标题。 */
type LessonFrontmatter = {
	title: string;
};

/** 首页目录里的一节：标题和链接。 */
type LessonLink = {
	title: string;
	url: string;
};

/** 首页目录里的一章：章标题页，以及挂在它下面的小节。 */
type Chapter = LessonLink & {
	lessons: LessonLink[];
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

/**
 * 按章整理目录：章标题页和它下面的小节。
 * @returns 首页按顺序展示的章节列表。
 */
export async function getChapters(): Promise<Chapter[]> {
	const lessons = await getLessons();
	const chapters = new Map<string, Chapter>();

	for (const lesson of lessons) {
		const slug = lesson.url.split("/").filter(Boolean).pop() ?? "";
		const numbered = /^(\d+)(?:\.(\d+))?-/.exec(slug);
		if (!numbered) continue;

		const [, major, minor] = numbered;
		const chapter = chapters.get(major);

		// `N.0` 是本章总览，`N` 是不分节的一课，两者都占一行章标题。
		if (minor === undefined || minor === "0" || !chapter) {
			chapters.set(major, { ...lesson, lessons: [] });
		} else {
			chapter.lessons.push(lesson);
		}
	}

	return [...chapters.values()];
}
