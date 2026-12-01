// The layout-pairings report and the delete flow: the most-used rule, the confirm summary and the
// executor. Pure modules with every dep mocked — no DOM, no IndexedDB.
import { describe, expect, it, vi } from "vitest";
import { LAYOUT, PROGRESS, SESSION } from "../src/atproto/lexicons.ts";
import { SHARED_PREFIX, type SessionRow } from "../src/atproto/records.ts";
import { emptyState, type SyncState } from "../src/atproto/sync.ts";
import {
	buildPairingsReport,
	deleteConfirmationSummary,
	deletePairingRecords,
	deletionPlan,
	labelFor,
	type DeletionDeps,
	type PairingsReportRow,
} from "../src/app/pairings.ts";
import { DEFAULT_SETTINGS, type Settings } from "../src/data/store.ts";
import type { StatMap } from "../src/stats/stats.ts";

const stat = (samples: number, errors = 0) => ({ ttMs16: 0, samples, errors });
const statMap = (...entries: [string, number, number?][]): StatMap =>
	Object.fromEntries(entries.map(([k, samples, errors = 0]) => [k, stat(samples, errors)]));
const session = (layout: string, rkey: string, chars = 0, ms = 0): SessionRow => ({ rkey, layout, atMs: 0, chars, errors: 0, ms, stats: {} });
const sharedKey = (rkey: string) => `${SHARED_PREFIX}${rkey}+${SHARED_PREFIX}${rkey}`;

const reportRow = (key: string, over: Partial<PairingsReportRow> = {}): PairingsReportRow => ({
	key,
	label: key,
	localSamples: 0,
	localErrors: 0,
	localRows: 0,
	pdsProgressSamples: 0,
	pdsProgressErrors: 0,
	pdsSessions: 0,
	pdsChars: 0,
	isMostUsed: false,
	...over,
});

const baseReportInput = {
	stats: [] as { key: string; stats: StatMap }[],
	settings: [] as { key: string; settings: Settings }[],
	history: [] as SessionRow[],
	progress: {} as Record<string, StatMap>,
	sessions: [] as SessionRow[],
	layoutRkeys: {} as Record<string, string>,
	progressRkeys: {} as Record<string, string>,
};

describe("buildPairingsReport", () => {
	it("marks the highest-usage pairing — a local row's samples, not the sum with the PDS samples — and sorts usage descending", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			stats: [
				{ key: "a+qwerty", stats: statMap(["k1", 10]) }, // usage 10: local wins over the PDS samples
				{ key: "b+qwerty", stats: statMap(["k1", 8]) }, // usage 8: local wins over the PDS samples
				{ key: "c+qwerty", stats: statMap(["k1", 2]) },
			],
			progress: { "a+qwerty": statMap(["k1", 5]), "b+qwerty": statMap(["k1", 8]) },
		});
		expect(rows.map((r) => r.key)).toEqual(["a+qwerty", "b+qwerty", "c+qwerty"]); // 10, 8, 2
		expect(rows.filter((r) => r.isMostUsed).map((r) => r.key)).toEqual(["a+qwerty"]);
	});

	it("uses the PDS progress samples for a pairing whose local stats row is gone", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			settings: [{ key: "b+qwerty", settings: DEFAULT_SETTINGS }],
			progress: { "b+qwerty": statMap(["k1", 6], ["k2", 2]) },
		});
		const b = rows.find((r) => r.key === "b+qwerty")!;
		expect(b.pdsProgressSamples).toBe(8); // the PDS record is the only evidence
		expect(b.localSamples).toBe(0);
		expect(rows.filter((r) => r.isMostUsed).map((r) => r.key)).toEqual(["b+qwerty"]);
	});

	it("breaks a usage tie to the pairing that appears first in the report order", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			stats: [
				{ key: "z+qwerty", stats: statMap(["k1", 9], ["k2", 1]) }, // usage 10
				{ key: "a+qwerty", stats: statMap(["k1", 10]) }, // usage 10
			],
		});
		expect(rows.map((r) => r.key)).toEqual(["a+qwerty", "z+qwerty"]); // equal usage, key asc
		expect(rows.filter((r) => r.isMostUsed).map((r) => r.key)).toEqual(["a+qwerty"]);
	});

	it("marks nothing when every pairing is empty", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			settings: [{ key: "a+qwerty", settings: DEFAULT_SETTINGS }],
			stats: [{ key: "b+qwerty", stats: statMap() }],
		});
		expect(rows.map((r) => r.key).sort()).toEqual(["a+qwerty", "b+qwerty"]); // kept, unmarked
		expect(rows.every((r) => !r.isMostUsed)).toBe(true);
	});

	it("sorts by usage descending, with equal usage ordered by key ascending", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			stats: [
				{ key: "z+qwerty", stats: statMap(["k1", 5]) },
				{ key: "a+qwerty", stats: statMap(["k1", 9]) },
				{ key: "m+qwerty", stats: statMap(["k1", 5]) },
			],
		});
		expect(rows.map((r) => r.key)).toEqual(["a+qwerty", "m+qwerty", "z+qwerty"]);
	});

	it("skips a pairing whose local rows are all gone and whose only evidence is a stale PDS record", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			progress: { "b+qwerty": statMap(["k1", 5]) },
			sessions: [session("c+qwerty", "s1", 5, 1)],
			progressRkeys: { "d+qwerty": "pk" },
			layoutRkeys: { "e+qwerty": "lk" },
			stats: [{ key: "f+qwerty", stats: statMap(["k1", 1]) }],
		});
		expect(rows.map((r) => r.key)).toEqual(["f+qwerty"]);
	});

	it("passes the registry rkeys through to the row", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			stats: [{ key: "a+qwerty", stats: statMap(["k1", 4]) }],
			layoutRkeys: { "a+qwerty": "lk" },
			progressRkeys: { "a+qwerty": "pk" },
		});
		const row = rows.find((r) => r.key === "a+qwerty")!;
		expect(row.layoutRkey).toBe("lk");
		expect(row.progressRkey).toBe("pk");
	});

	it("counts the local row and the PDS progress totals, and sessions/chars come from the fresh pull alone", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			stats: [{ key: "a+qwerty", stats: statMap(["k1", 10], ["k2", 5], ["k3", 2, 3]) }], // 17 samples, 3 errors, 3 rows
			progress: { "a+qwerty": statMap(["k1", 7]) },
			history: [session("a+qwerty", "h1", 100, 10), session("a+qwerty", "h2", 200, 20), session("b+qwerty", "h3", 50, 5)],
			sessions: [session("a+qwerty", "s1", 30, 3), session("a+qwerty", "s2", 70, 7), session("b+qwerty", "s3", 35, 4)],
		});
		const a = rows.find((r) => r.key === "a+qwerty")!;
		expect(a.localSamples).toBe(17);
		expect(a.localErrors).toBe(3);
		expect(a.localRows).toBe(3);
		expect(a.pdsProgressSamples).toBe(7);
		// Sessions and chars read from the fresh pull, never the local history cache.
		expect(a.pdsSessions).toBe(2);
		expect(a.pdsChars).toBe(100);
		const b = rows.find((r) => r.key === "b+qwerty")!;
		expect(b.localSamples).toBe(0);
		expect(b.pdsSessions).toBe(1);
		expect(b.pdsChars).toBe(35);
	});

	it("shows one session source, not the sum of the cache and the pull", () => {
		const rows = buildPairingsReport({
			...baseReportInput,
			stats: [{ key: "a+qwerty", stats: statMap(["k1", 10]) }],
			history: [session("a+qwerty", "h1", 999, 10)], // cache holds a stale row the pull no longer has
			sessions: [session("a+qwerty", "s1", 40, 3)],
		});
		const a = rows.find((r) => r.key === "a+qwerty")!;
		expect(a.pdsSessions).toBe(1);
		expect(a.pdsChars).toBe(40);
	});
});

describe("labelFor", () => {
	it("labels a shared pairing by its rkey and a local pairing by board and keymap", () => {
		expect(labelFor(sharedKey("abc123"))).toBe("shared layout abc123");
		expect(labelFor("go60+qwerty")).toBe("go60 + qwerty");
	});

	it("strips the import: prefix from the geometry and the keymap", () => {
		expect(labelFor("import:corne+qwerty")).toBe("corne + qwerty");
		expect(labelFor("go60+import:colemak")).toBe("go60 + colemak");
	});

	it("names both halves of a mixed pairing, so two pairings on one shared board read differently", () => {
		expect(labelFor("shared:abc123+import:go60-36")).toBe("shared abc123 + go60-36");
		expect(labelFor("go60+shared:abc123")).toBe("go60 + shared abc123");
		expect(labelFor("shared:abc123+import:go60-36")).not.toBe(labelFor(sharedKey("abc123")));
	});
});

describe("deleteConfirmationSummary", () => {
	const base = {
		key: sharedKey("abc123"),
		report: reportRow(sharedKey("abc123")),
		sessions: [] as SessionRow[],
		history: [] as SessionRow[],
		boards: [] as { id: string }[],
		maps: [] as { id: string }[],
		hasLocalStats: true,
		hasLocalSettings: true,
		activeKey: "go60+qwerty",
		mostUsedKey: undefined as string | undefined,
	};

	it("passes the explicit local-row flags straight through, never derived from the report or the block", () => {
		const blocked = deleteConfirmationSummary({
			...base,
			key: "a+qwerty",
			activeKey: "a+qwerty",
			report: reportRow("a+qwerty", { localRows: 0 }),
			hasLocalStats: true,
			hasLocalSettings: true,
		});
		expect(blocked.localStatsRow).toBe(true);
		expect(blocked.localSettingsRow).toBe(true);
		expect(blocked.blocked).toBe("the layout on screen — never deleted");
		const clean = deleteConfirmationSummary({
			...base,
			key: "a+qwerty",
			activeKey: "other+qwerty",
			report: reportRow("a+qwerty", { localRows: 3 }),
			hasLocalStats: false,
			hasLocalSettings: false,
		});
		expect(clean.localStatsRow).toBe(false);
		expect(clean.localSettingsRow).toBe(false);
		expect(clean.blocked).toBeUndefined();
	});

	it("reports the active message ahead of the most-used message, and the most-used message alone", () => {
		const both = deleteConfirmationSummary({ ...base, key: "a+qwerty", activeKey: "a+qwerty", mostUsedKey: "a+qwerty" });
		expect(both.blocked).toBe("the layout on screen — never deleted");
		const mostUsed = deleteConfirmationSummary({ ...base, key: "a+qwerty", activeKey: "other+qwerty", mostUsedKey: "a+qwerty" });
		expect(mostUsed.blocked).toBe("the most-used layout — never deleted");
		expect(mostUsed.isActive).toBe(false);
	});

	it("reports the shared pairing's board/map files, never an imported pairing's", () => {
		const shared = deleteConfirmationSummary({
			...base,
			boards: [{ id: "shared:abc123" }, { id: "shared:other" }],
			maps: [{ id: "shared:abc123" }],
		});
		expect(shared.localBoardFile).toBe(true);
		expect(shared.localMapFile).toBe(true);
		const missed = deleteConfirmationSummary({ ...base, boards: [{ id: "shared:other" }], maps: [] });
		expect(missed.localBoardFile).toBe(false);
		expect(missed.localMapFile).toBe(false);
		const imported = deleteConfirmationSummary({
			...base,
			key: "import:corne+qwerty",
			boards: [{ id: "import:corne" }],
			maps: [{ id: "qwerty" }],
		});
		expect(imported.localBoardFile).toBe(false);
		expect(imported.localMapFile).toBe(false);
	});

	it("reports the PDS layout rkey for shared pairings only", () => {
		const shared = deleteConfirmationSummary({ ...base, report: reportRow(sharedKey("abc123"), { layoutRkey: "abc123" }) });
		expect(shared.pdsLayoutRkeys).toEqual(["abc123"]);
		const sharedNoRow = deleteConfirmationSummary({ ...base, report: undefined });
		expect(sharedNoRow.pdsLayoutRkeys).toEqual([]);
		const imported = deleteConfirmationSummary({
			...base,
			key: "import:corne+qwerty",
			report: reportRow("import:corne+qwerty", { layoutRkey: "abc123" }),
		});
		expect(imported.pdsLayoutRkeys).toEqual([]);
	});

	it("reports the progress rkey, the fresh-pull session rkeys and the local history count", () => {
		const key = "a+qwerty";
		const out = deleteConfirmationSummary({
			...base,
			key,
			report: reportRow(key, { progressRkey: "prk1" }),
			sessions: [session(key, "s1"), session(key, "s2"), session("b+qwerty", "s3")],
			history: [session(key, "h1"), session(key, "h2"), session("b+qwerty", "h3")],
		});
		expect(out.pdsProgressRkey).toBe("prk1");
		expect(out.pdsSessionRkeys).toEqual(["s1", "s2"]);
		expect(out.localHistoryRows).toBe(2);
		expect(out.label).toBe("a + qwerty");
	});

	it("reports the most-used and active flags", () => {
		const key = "a+qwerty";
		const out = deleteConfirmationSummary({ ...base, key, report: reportRow(key, { isMostUsed: true }), activeKey: key });
		expect(out.isMostUsed).toBe(true);
		expect(out.isActive).toBe(true);
		const none = deleteConfirmationSummary({ ...base, key, report: undefined, activeKey: "other+qwerty" });
		expect(none.isMostUsed).toBe(false);
		expect(none.isActive).toBe(false);
	});
});

describe("deletePairingRecords", () => {
	const KEY = sharedKey("abc123");
	const OTHER = "b+qwerty";

	const purgeState = (): SyncState => ({
		...emptyState(),
		settingsLocalAt: 123,
		lastPull: 456,
		progressSeen: { [KEY]: { k1: stat(3) }, [OTHER]: { k1: stat(2) } },
		progressRkeys: { [KEY]: "prk1", [OTHER]: "prk2" },
		layoutRkeys: { [KEY]: "abc123", [OTHER]: "abc2" },
		outbox: [
			{ layout: KEY, chars: 1, errors: 0, ms: 2, stats: {} },
			{ layout: OTHER, chars: 3, errors: 0, ms: 4, stats: {} },
		],
	});

	function fakeDeps(over: Partial<DeletionDeps> = {}) {
		const log: string[] = [];
		const state = purgeState();
		const history = [session(KEY, "h1"), session(KEY, "h2"), session(OTHER, "h3")];
		const deps: DeletionDeps = {
			deleteStats: vi.fn((key: string) => {
				log.push(`deleteStats ${key}`);
			}),
			deleteSettings: vi.fn((key: string) => {
				log.push(`deleteSettings ${key}`);
			}),
			loadHistory: vi.fn(async () => history),
			saveHistory: vi.fn(async (rows: SessionRow[]) => {
				log.push(`saveHistory ${rows.map((r) => r.rkey).join(",")}`);
			}),
			deleteRecord: vi.fn((collection: string, rkey: string) => {
				log.push(`deleteRecord ${collection} ${rkey}`);
			}),
			loadSyncState: vi.fn(async () => state),
			saveSyncState: vi.fn(async () => {
				log.push("saveSyncState");
			}),
			forgetGeometry: vi.fn((id: string) => {
				log.push(`forgetGeometry ${id}`);
			}),
			forgetKeymap: vi.fn((id: string) => {
				log.push(`forgetKeymap ${id}`);
			}),
			deleteBoard: vi.fn(async (id: string) => {
				log.push(`deleteBoard ${id}`);
			}),
			deleteMap: vi.fn(async (id: string) => {
				log.push(`deleteMap ${id}`);
			}),
			...over,
		};
		return { deps, log, state };
	}

	function buildInput(over: Record<string, unknown> = {}) {
		return {
			key: KEY,
			report: reportRow(KEY, { layoutRkey: "abc123", progressRkey: "prk1" }),
			activeKey: "other+qwerty",
			mostUsedKey: "go60+qwerty",
			sessions: [session(KEY, "s1"), session(KEY, "s2"), session(OTHER, "s3")],
			boards: [{ id: "shared:abc123" }],
			maps: [{ id: "shared:abc123" }],
			...over,
		};
	}

	it("refuses to delete the layout on screen, and the most-used pairing, and touches nothing", async () => {
		for (const [key, activeKey, mostUsedKey] of [
			["other+qwerty", "other+qwerty", "go60+qwerty"],
			["go60+qwerty", "other+qwerty", "go60+qwerty"],
		] as const) {
			const { deps } = fakeDeps();
			const refused = deletePairingRecords(buildInput({ key, activeKey, mostUsedKey, report: reportRow(key) }), deps);
			await expect(refused).rejects.toThrow(key === activeKey ? "refusing to delete the layout on screen" : "refusing to delete the most-used layout");
			expect(deps.deleteStats).not.toHaveBeenCalled();
			expect(deps.deleteRecord).not.toHaveBeenCalled();
			expect(deps.saveSyncState).not.toHaveBeenCalled();
		}
	});

	it("deletes the stats and settings rows for the pairing", async () => {
		const { deps } = fakeDeps();
		await deletePairingRecords(buildInput(), deps);
		expect(deps.deleteStats).toHaveBeenCalledTimes(1);
		expect(deps.deleteStats).toHaveBeenCalledWith(KEY);
		expect(deps.deleteSettings).toHaveBeenCalledTimes(1);
		expect(deps.deleteSettings).toHaveBeenCalledWith(KEY);
	});

	it("deletes the pairing's history rows and leaves the rest", async () => {
		const { deps } = fakeDeps();
		await deletePairingRecords(buildInput(), deps);
		expect(deps.loadHistory).toHaveBeenCalledTimes(1);
		const saved = vi.mocked(deps.saveHistory).mock.calls[0]![0];
		expect(saved.map((r) => r.rkey)).toEqual(["h3"]);
	});

	it("deletes the shared pairing's PDS layout, progress and session records, in order", async () => {
		const { deps, log } = fakeDeps();
		await deletePairingRecords(buildInput(), deps);
		expect(vi.mocked(deps.deleteRecord).mock.calls).toEqual([
			[LAYOUT, "abc123"],
			[PROGRESS, "prk1"],
			[SESSION, "s1"],
			[SESSION, "s2"],
		]);
		expect(log.indexOf("deleteStats " + KEY)).toBeLessThan(log.indexOf(`deleteRecord ${LAYOUT} abc123`));
		expect(log[log.length - 1]).toBe("saveSyncState");
	});

	it("forgets and deletes the shared board and keymap files", async () => {
		const { deps, log } = fakeDeps();
		await deletePairingRecords(buildInput(), deps);
		expect(deps.forgetGeometry).toHaveBeenCalledWith("shared:abc123");
		expect(deps.deleteBoard).toHaveBeenCalledWith("shared:abc123");
		expect(deps.forgetKeymap).toHaveBeenCalledWith("shared:abc123");
		expect(deps.deleteMap).toHaveBeenCalledWith("shared:abc123");
		const boardAt = log.indexOf("forgetGeometry shared:abc123");
		const mapAt = log.indexOf("forgetKeymap shared:abc123");
		expect(boardAt).toBeLessThan(mapAt);
		expect(mapAt).toBeLessThan(log.indexOf("saveSyncState"));
	});

	it("keeps an imported pairing's files and never deletes its layout record", async () => {
		const { deps } = fakeDeps();
		const imported = "import:corne+qwerty";
		const result = await deletePairingRecords(
			buildInput({
				key: imported,
				report: reportRow(imported, { progressRkey: "prk1" }),
				sessions: [session(imported, "s1")],
				boards: [{ id: "import:corne" }],
				maps: [{ id: "qwerty" }],
			}),
			deps,
		);
		expect(deps.forgetGeometry).not.toHaveBeenCalled();
		expect(deps.deleteBoard).not.toHaveBeenCalled();
		expect(deps.forgetKeymap).not.toHaveBeenCalled();
		expect(deps.deleteMap).not.toHaveBeenCalled();
		const records = vi.mocked(deps.deleteRecord).mock.calls;
		expect(records.filter(([collection]) => collection === LAYOUT)).toEqual([]);
		expect(records.filter(([collection]) => collection === PROGRESS)).toEqual([[PROGRESS, "prk1"]]);
		expect(records.filter(([collection]) => collection === SESSION)).toEqual([[SESSION, "s1"]]);
		expect(result.ok).toBe(true);
		expect(result.problems).toEqual([]);
	});

	it("purges the pairing's progressSeen, progressRkeys, layoutRkeys and outbox rows, and saves the purged state", async () => {
		const { deps, state } = fakeDeps();
		await deletePairingRecords(buildInput(), deps);
		expect(deps.saveSyncState).toHaveBeenCalledTimes(1);
		const saved = vi.mocked(deps.saveSyncState).mock.calls[0]![0];
		expect(saved.progressSeen?.[KEY]).toBeUndefined();
		expect(saved.progressRkeys?.[KEY]).toBeUndefined();
		expect(saved.layoutRkeys?.[KEY]).toBeUndefined();
		expect(saved.outbox).toHaveLength(1);
		expect(saved.outbox[0]!.layout).toBe(OTHER);
		// The rest of the state survives the purge untouched.
		expect(saved.progressSeen?.[OTHER]).toBe(state.progressSeen?.[OTHER]);
		expect(saved.progressRkeys?.[OTHER]).toBe("prk2");
		expect(saved.layoutRkeys?.[OTHER]).toBe("abc2");
		expect(saved.settingsLocalAt).toBe(123);
		expect(saved.lastPull).toBe(456);
	});

	it("reports a PDS failure as a problem without stranding the rest of the delete", async () => {
		const { deps } = fakeDeps();
		deps.deleteRecord = vi.fn(async (collection: string) => {
			if (collection === LAYOUT) throw new Error("PDS refused");
		});
		const result = await deletePairingRecords(buildInput(), deps);
		expect(result.ok).toBe(false);
		expect(result.problems).toEqual(["PDS layout record abc123: PDS refused"]);
		expect(deps.deleteRecord).toHaveBeenCalledWith(PROGRESS, "prk1"); // the rest still ran
		expect(deps.saveSyncState).toHaveBeenCalled();
	});
});

// The record set that prompted the feature, key for key: one imported keymap on a shipped board with all
// the typing, and two stale pairings that both sit on the old shared board — one of them paired with
// that same imported keymap.
describe("a pairing does not own its halves", () => {
	const MAIN = "go60+import:go60-36";
	const MIXED = "shared:3mztdpsa3ac22+import:go60-36";
	const OLD = sharedKey("3mztdpsa3ac22");
	const boards = [{ id: "shared:3mztdpsa3ac22" }, { id: "shared:3n3lq3u2qis2s" }];
	const maps = [{ id: "import:go60-36" }, { id: "shared:3mztdpsa3ac22" }, { id: "shared:3n3lq3u2qis2s" }];
	const layoutRecords = ["3mztdpsa3ac22", "3n3lq3u2qis2s"];
	const plan = (key: string, otherKeys: string[]) => deletionPlan({ key, otherKeys, boards, maps, layoutRecords });

	it("never takes the imported keymap, and keeps a shared board another pairing still uses", () => {
		expect(plan(MIXED, [MAIN, MIXED, OLD])).toEqual({ boardId: undefined, mapId: undefined, layoutRkeys: [] });
	});

	it("keeps the shared board and its PDS record while the mixed pairing still names them", () => {
		expect(plan(OLD, [MAIN, MIXED, OLD])).toEqual({ boardId: undefined, mapId: "shared:3mztdpsa3ac22", layoutRkeys: [] });
	});

	it("takes the board, the keymap and the layout record with the last pairing that names them, in either order", () => {
		expect(plan(OLD, [MAIN, OLD])).toEqual({ boardId: "shared:3mztdpsa3ac22", mapId: "shared:3mztdpsa3ac22", layoutRkeys: ["3mztdpsa3ac22"] });
		expect(plan(MIXED, [MAIN, MIXED])).toEqual({ boardId: "shared:3mztdpsa3ac22", mapId: undefined, layoutRkeys: ["3mztdpsa3ac22"] });
	});

	it("leaves a layout record alone when the PDS does not hold it", () => {
		expect(deletionPlan({ key: OLD, otherKeys: [MAIN], boards, maps, layoutRecords: [] }).layoutRkeys).toEqual([]);
	});

	it("the confirm sheet and the deletion follow the same plan", async () => {
		const input = { key: MIXED, report: reportRow(MIXED, { progressRkey: "3n2mdwqgp3c2v" }), sessions: [session(MIXED, "s1")], boards, maps, otherKeys: [MAIN, MIXED, OLD], layoutRecords, activeKey: MAIN, mostUsedKey: MAIN };
		const summary = deleteConfirmationSummary({ ...input, history: [], hasLocalStats: true, hasLocalSettings: true });
		expect(summary).toMatchObject({ label: "shared 3mztdpsa3ac22 + go60-36", localBoardFile: false, localMapFile: false, pdsLayoutRkeys: [], pdsProgressRkey: "3n2mdwqgp3c2v", pdsSessionRkeys: ["s1"] });
		const calls: string[] = [];
		const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args].join(" "));
		const result = await deletePairingRecords(input, {
			deleteStats: note("deleteStats"), deleteSettings: note("deleteSettings"), loadHistory: async () => [], saveHistory: () => {},
			deleteRecord: note("deleteRecord"), loadSyncState: async () => emptyState(), saveSyncState: () => {},
			forgetGeometry: note("forgetGeometry"), forgetKeymap: note("forgetKeymap"), deleteBoard: note("deleteBoard"), deleteMap: note("deleteMap"),
		});
		expect(result.ok).toBe(true);
		expect(calls).toEqual([`deleteStats ${MIXED}`, `deleteSettings ${MIXED}`, `deleteRecord ${PROGRESS} 3n2mdwqgp3c2v`, `deleteRecord ${SESSION} s1`]);
	});

	it("the pairing on screen counts as a user of its halves even when the report has no row for it", () => {
		const summary = deleteConfirmationSummary({ key: OLD, report: reportRow(OLD), sessions: [], history: [], boards, maps, layoutRecords, hasLocalStats: false, hasLocalSettings: false, activeKey: "shared:3mztdpsa3ac22+qwerty", mostUsedKey: undefined });
		expect(summary).toMatchObject({ localBoardFile: false, localMapFile: true, pdsLayoutRkeys: [] });
	});
});
