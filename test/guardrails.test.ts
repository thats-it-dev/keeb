// Checks on the repo itself rather than on app behaviour. They run with `npm test`, so an agent meets them
// on every local run, not only in CI. AGENTS.md explains each rule.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");

function files(dir: string, ext: RegExp): string[] {
	return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && ext.test(e.name))
		.map((e) => relative(root, join(e.parentPath, e.name)));
}

const read = (file: string) => readFileSync(join(root, file), "utf8");

const stripTsComments = (src: string) =>
	src
		.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
		.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p1: string) => p1 + " ".repeat(m.length - p1.length));

const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));

function lineOf(text: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
	return line;
}

function cssBlocks(path: string, content: string): { text: string; offset: number }[] {
	if (/\.css$/i.test(path)) return [{ text: content, offset: 0 }];
	const out: { text: string; offset: number }[] = [];
	if (/\.html?$/i.test(path)) {
		for (const m of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
			out.push({ text: m[1], offset: (m.index ?? 0) + m[0].indexOf(m[1]) });
		}
	} else {
		for (const m of content.matchAll(/\bcss`([\s\S]*?)`/g)) {
			out.push({ text: m[1], offset: (m.index ?? 0) + 4 });
		}
	}
	return out;
}

const RESERVED_KIT_RE =
	/(?:^|[}\n;])\s*\.(form|card|rows|empty|notice|kv|icon-btn|switch|seg|dot|badge|status)(?:\.[a-z0-9_-]+|\[[^\]]+\])?\s*\{/gi;

describe("guardrails", () => {
	it("package.json name matches app.config.json name", () => {
		const pkg = JSON.parse(read("package.json")).name;
		const app = JSON.parse(read("app.config.json")).name;
		expect(pkg, "set package.json (and package-lock.json) name to the app name").toBe(app);
	});

	it("docs/spec.md is written, not the starter", () => {
		if (JSON.parse(read("package.json")).name === "app-template") return;
		let spec = "";
		try {
			spec = read("docs/spec.md");
		} catch {}
		expect(spec, "write docs/spec.md (see AGENTS.md, Spec)").not.toBe("");
		expect(spec.includes("starter spec:"), "docs/spec.md is still the starter: replace every section from Michael's request").toBe(false);
	});

	it("CI's Playwright image matches the @playwright/test version", () => {
		const want = JSON.parse(read("package.json")).devDependencies?.["@playwright/test"];
		const image = /mcr\.microsoft\.com\/playwright:v([\d.]+)-/.exec(read(".github/workflows/deploy.yml"))?.[1];
		expect(image, "set the container tag in .github/workflows/deploy.yml to v<@playwright/test version>-noble").toBe(want);
	});

	// Styles may only use tokens the kit defines (AGENTS.md lists them). A made-up name such as --tk-accent-fill
	// resolves to nothing, so the element renders without colour, border or fill, and no test sees it.
	it("CSS custom properties come from the kit", () => {
		let kitCss = "";
		try {
			kitCss = read(".kit/kit.css");
		} catch {}
		expect(kitCss, "run `npm run kit-types` first; it fetches the kit's stylesheet into .kit/").not.toBe("");
		const kit = new Set([...kitCss.matchAll(/--([A-Za-z][\w-]*)\s*:/g)].map((m) => m[1]));
		try {
			const api = JSON.parse(read(".kit/api.json")) as { cssProps?: string[] };
			for (const p of api.cssProps ?? []) kit.add(p.replace(/^--/, ""));
		} catch {}
		for (const runtime of ["app-top", "app-h"]) kit.add(runtime);
		const sources = [...files("src", /\.(?:ts|js|css|html)$/), "index.html"];
		const unknown: string[] = [];
		for (const f of sources) {
			const text = read(f);
			const own = new Set([...text.matchAll(/--([A-Za-z][\w-]*)\s*:/g)].map((m) => m[1]));
			for (const m of text.matchAll(/var\(\s*--([A-Za-z][\w-]*)/g)) {
				if (!kit.has(m[1]) && !own.has(m[1])) unknown.push(`${f}: --${m[1]}`);
			}
		}
		const colours = [...kit].filter((t) => !/^(?:font|safe|sidebar|aside|radius)/.test(t)).map((t) => `--${t}`).join(", ");
		expect([...new Set(unknown)], `the kit defines no such token (AGENTS.md, Styling); colours are ${colours}; shape and type are --radius, --font-body, --font-display, --font-mono`).toEqual([]);
	});

	// Deterministic kit conformance rules (same checks as @thatsit/kit/lint): catch hand-rolled dialogs, pasted SVGs,
	// hardcoded colors/fonts/radii, reserved class collisions, iOS input zoom, contrast bugs, inline alerts, and bad badges.
	it("app UI follows @thatsit/kit rules", () => {
		const appName = JSON.parse(read("app.config.json")).name as string;
		const sources = [...files("src", /\.(?:ts|js|css|html)$/), "index.html"];
		const issues: string[] = [];
		const add = (f: string, content: string, idx: number, rule: string, msg: string) => {
			issues.push(`${f}:${lineOf(content, idx)} [${rule}] ${msg}`);
		};

		let toastCaller: { file: string; content: string; idx: number } | undefined;
		let hasToastHost = false;

		for (const f of sources) {
			const content = read(f);
			const isCode = /\.(?:ts|js)$/i.test(f);
			const clean = isCode ? stripTsComments(content) : content;

			if (/<tk-toasts\b/i.test(content)) hasToastHost = true;
			if (!toastCaller && isCode) {
				const tm = /\btoast\s*\(/.exec(clean);
				if (tm) toastCaller = { file: f, content, idx: tm.index };
			}

			for (const m of clean.matchAll(/<dialog\b/gi)) add(f, content, m.index ?? 0, "raw-dialog", "Use <tk-sheet> or <tk-confirm> instead of <dialog>.");
			for (const m of clean.matchAll(/<path\s[^>]*\bd=/gi)) add(f, content, m.index ?? 0, "pasted-svg", "Import kit icons (SETTINGS_ICON, ..., ICONS[name]) instead of pasting SVG paths.");
			for (const m of clean.matchAll(/>\s*☰\s*</g)) add(f, content, m.index ?? 0, "unicode-ui-icon", "Use <tk-header> inside <tk-shell> or MENU_ICON instead of raw ☰.");
			for (const m of clean.matchAll(/>\s*goal reached!?\s*</gi)) add(f, content, m.index ?? 0, "inline-goal-reached", 'Use @tk-goal-reached + toast("Goal reached") instead of inserted text.');
			for (const m of clean.matchAll(/\baside-badge\s*=\s*(?:""|''|\$\{[^}]*["'][•·.*\-–—]["'][^}]*\}|["'][•·.*\-–—]["'])/g)) {
				add(f, content, m.index ?? 0, "bad-aside-badge", "Omit aside-badge unless showing a real count or short label.");
			}
			if (/\brole\s*=\s*["']tablist["']/i.test(clean) || (/class\s*=\s*["'][^"']*\btabs\b/i.test(clean) && /\baria-pressed\s*=/i.test(clean))) {
				add(f, content, Math.max(0, clean.search(/\brole\s*=\s*["']tablist["']|class\s*=\s*["'][^"']*\btabs\b/i)), "hand-rolled-tabs", "Use <tk-tabs> instead of hand-built tabs.");
			}
			if (isCode) {
				for (const m of clean.matchAll(/\bfrom\s+["']lit(?:\/[^"']*)?["']/g)) {
					add(f, content, m.index ?? 0, "lit-from-npm", 'Import Lit from "https://kit.thatsit.app/lit.js", never "lit".');
				}
				if (/\bextends\s+LitElement\b/.test(clean) && /\bstatic\s+styles\s*=\s*(?:\[[\s\S]*?)?\bcss`/.test(clean) && !/\bsharedStyles\b/.test(clean)) {
					add(f, content, Math.max(0, clean.search(/\bstatic\s+styles\b/)), "missing-shared-styles", "Place sharedStyles first in static styles.");
				}
				for (const m of clean.matchAll(/(?:window\.|globalThis\.|(?<![.\w$]))(alert|confirm)\s*\(/g)) {
					const idx = m.index ?? 0;
					const before = clean.slice(Math.max(0, idx - 24), idx);
					if (/\b(?:function|async|export)\s+$/.test(before)) continue;
					if (!/^(?:window|globalThis)\./.test(m[0]) && new RegExp(`\\b(?:function|const|let|var)\\s+${m[1]}\\b`).test(clean)) continue;
					add(f, content, idx, "window-alert-confirm", m[1] === "confirm" ? "Use <tk-confirm> instead of confirm()." : "Use toast() instead of alert().");
				}
			}
			if (appName !== "app-template") {
				for (const m of clean.matchAll(/data-key\s*=\s*["']app:theme["']|watchTheme\(\s*["']app:theme["']\s*\)/g)) {
					add(f, content, m.index ?? 0, "starter-theme-key", `Use "${appName}:theme" instead of starter "app:theme".`);
				}
			}

			for (const block of cssBlocks(f, content)) {
				const cssText = stripCssComments(block.text);
				for (const m of cssText.matchAll(/:\s*(#[0-9a-f]{3,8}\b|rgba?\s*\([^)]*\))/gi)) {
					add(f, content, block.offset + (m.index ?? 0), "hardcoded-color", `Hardcoded color "${m[1]}"; use kit tokens.`);
				}
				for (const m of cssText.matchAll(/\bfont-family\s*:\s*([^;}\n]+)/gi)) {
					if (!/^(?:var\(--font-[\w-]+\)|inherit|initial|unset)$/i.test(m[1].trim())) {
						add(f, content, block.offset + (m.index ?? 0), "hardcoded-font-family", `Hardcoded font-family "${m[1].trim()}"; use var(--font-*).`);
					}
				}
				for (const m of cssText.matchAll(/\bborder-radius\s*:\s*([^;}\n]+)/gi)) {
					const val = m[1].trim();
					if (!/^(?:0|0px|50%|999px|9999px|var\(--radius\)|inherit)$/i.test(val) && /\d/.test(val)) {
						add(f, content, block.offset + (m.index ?? 0), "hardcoded-radius", `Hardcoded border-radius "${val}"; use var(--radius).`);
					}
				}
				for (const m of cssText.matchAll(RESERVED_KIT_RE)) {
					add(f, content, block.offset + (m.index ?? 0), "kit-class-redeclared", `Do not re-declare or collide with sharedStyles class ".${m[1]}".`);
				}
				for (const rm of cssText.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
					const sel = rm[1].trim();
					const body = rm[2];
					const off = block.offset + (rm.index ?? 0);
					if (/\b(?:input|select|textarea)\b/i.test(sel) && !/checkbox|radio|range|file/i.test(sel)) {
						const fs = /\bfont-size\s*:\s*(\d+(?:\.\d+)?)(px|rem|em)\b/i.exec(body);
						if (fs) {
							const px = fs[2].toLowerCase() === "px" ? Number.parseFloat(fs[1]) : Number.parseFloat(fs[1]) * 16;
							if (px < 16) add(f, content, off, "input-font-zoom", `Form control "${sel}" font-size ${fs[1]}${fs[2]} < 16px triggers iOS zoom.`);
						}
					}
					if (/\bbackground(?:-color)?\s*:\s*var\(\s*--primary\s*\)/i.test(body) && /\bcolor\s*:\s*var\(\s*--bg\s*\)/i.test(body)) {
						add(f, content, off, "primary-bg-contrast", `Selector "${sel}" puts --bg text on --primary (~1.7:1 in light mode).`);
					}
				}
			}
		}

		if (toastCaller && !hasToastHost) {
			add(toastCaller.file, toastCaller.content, toastCaller.idx, "toast-without-host", "toast() called with no <tk-toasts> mounted.");
		}
		expect([...new Set(issues)]).toEqual([]);
	});

	it("e2e tests do not sleep", () => {
		const sleeps = files("e2e", /\.ts$/).filter((f) => /\bwaitForTimeout\s*\(/.test(read(f)));
		expect(sleeps, "wait on a condition with expect(...).toPass() or a locator assertion instead").toEqual([]);
	});
});
