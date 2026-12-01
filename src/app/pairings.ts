// The layout-pairings report and the delete flow: pure, mockable, no Lit/DOM/IndexedDB at module level.
// Everything the pairings dialog renders and everything the delete flow writes comes from this module.
// The most-used rule is stated in one comment here; it is the only correctness signal the dialog uses.
import { LAYOUT, PROGRESS, SESSION } from "../atproto/lexicons.ts";
import { SHARED_PREFIX, type SessionRow } from "../atproto/records.ts";
import type { SyncState } from "../atproto/sync.ts";
import type { Settings } from "../data/store.ts";
import type { StatMap } from "../stats/stats.ts";

export type PairingsInput = {
	/** Local stats rows, one per pairing key (all of them). */
	stats: { key: string; stats: StatMap }[];
	/** Local settings rows, one per pairing key. */
	settings: { key: string; settings: Settings }[];
	/** Session rows cached locally, keyed by rkey, layout field per row. */
	history: SessionRow[];
	/** The pull's per-pairing progress: StatMap per pairing key. */
	progress: Record<string, StatMap>;
	/** The pull's fresh sessions. */
	sessions: SessionRow[];
	/** The sync state's records: which shared layout rkey belongs to which pairing. */
	layoutRkeys: Record<string, string>;
	/** The sync state's records: which progress rkey belongs to which pairing. */
	progressRkeys: Record<string, string>;
};

export type PairingsReportRow = {
	key: string;
	label: string;
	localSamples: number;
	localErrors: number;
	/** Number of per-key rows in the local stats map for this pairing. */
	localRows: number;
	pdsProgressSamples: number;
	pdsProgressErrors: number;
	/** Sessions and chars from the fresh pull only. The local history cache is a copy of the same
	 *  records, so the two are never summed. */
	pdsSessions: number;
	pdsChars: number;
	layoutRkey?: string;
	progressRkey?: string;
	isMostUsed: boolean;
};

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const countByKey = (rows: { key: string; stats: StatMap }[]) => {
	const out: Record<string, { samples: number; errors: number; rows: number }> = {};
	for (const { key, stats } of rows) {
		const acc = (out[key] ??= { samples: 0, errors: 0, rows: 0 });
		for (const s of Object.values(stats)) {
			acc.rows += 1;
			acc.samples += num(s.samples);
			acc.errors += num(s.errors);
		}
	}
	return out;
};

const totals = (sessions: SessionRow[], key: string) => {
	let n = 0;
	let chars = 0;
	for (const s of sessions) {
		if (s.layout !== key) continue;
		n += 1;
		chars += num(s.chars);
	}
	return { sessions: n, chars };
};

const sums = (stats: StatMap | undefined) => {
	let samples = 0;
	let errors = 0;
	for (const s of Object.values(stats ?? {})) {
		samples += num(s.samples);
		errors += num(s.errors);
	}
	return { samples, errors };
};

/** A pairing's display name: the rkey for shared layouts, otherwise the board's layout file name and
 *  the keymap (the `import:` prefix is the file-import marker, not the name). */
export function labelFor(key: string): string {
	if (key.startsWith(SHARED_PREFIX)) {
		const rkey = key.split("+")[0].slice(SHARED_PREFIX.length);
		return `shared layout ${rkey}`;
	}
	const at = key.lastIndexOf("+");
	const geometry = at < 0 ? key : key.slice(0, at);
	const keymap = at < 0 ? "" : key.slice(at + 1);
	const clean = geometry.replace(/^import:/, "");
	return keymap ? `${clean} + ${keymap.replace(/^import:/, "")}` : clean;
}

/**
 * The most-used rule — the only correctness signal the dialog uses. Usage is the local stats samples
 * when a local stats row exists — the PDS progress record holds exactly the bytes this device pushed,
 * so summing the two counts this device's own strokes twice — otherwise the PDS progress record's
 * samples. A pairing whose local rows are all gone (orphaned by a publish carry or a deletion) is
 * skipped: its only evidence is a stale PDS record, which cannot out-compete the pairing it was folded
 * into. Session counts are shown as context (from the fresh pull only) and never counted. The highest-
 * usage pairing is marked; the tie breaks to the row that appears first in report order (usage
 * descending, key ascending); if every pairing is empty, no pairing is marked.
 */
export function buildPairingsReport(input: PairingsInput): PairingsReportRow[] {
	const localStatsKeys = new Set(input.stats.map((r) => r.key));
	const settingsKeys = new Set(input.settings.map((r) => r.key));
	const historyKeys = new Set(input.history.map((s) => s.layout));
	const keys = new Set<string>([
		...localStatsKeys,
		...settingsKeys,
		...historyKeys,
		...Object.keys(input.progress),
		...input.sessions.map((s) => s.layout),
		...Object.keys(input.layoutRkeys),
		...Object.keys(input.progressRkeys),
	]);
	const local = countByKey(input.stats);
	const rows: PairingsReportRow[] = [];
	for (const key of keys) {
		// A pairing with no local stats, settings or history rows can only have stale PDS evidence left;
		// it renders nothing a learner can act on.
		if (!localStatsKeys.has(key) && !settingsKeys.has(key) && !historyKeys.has(key)) continue;
		const localTotals = local[key] ?? { samples: 0, errors: 0, rows: 0 };
		const pds = sums(input.progress[key]);
		const pdsSessions = totals(input.sessions, key);
		rows.push({
			key,
			label: labelFor(key),
			localSamples: localTotals.samples,
			localErrors: localTotals.errors,
			localRows: localTotals.rows,
			pdsProgressSamples: pds.samples,
			pdsProgressErrors: pds.errors,
			pdsSessions: pdsSessions.sessions,
			pdsChars: pdsSessions.chars,
			layoutRkey: input.layoutRkeys[key],
			progressRkey: input.progressRkeys[key],
			isMostUsed: false,
		});
	}
	const usage = (r: PairingsReportRow): number => (localStatsKeys.has(r.key) ? r.localSamples : r.pdsProgressSamples);
	rows.sort((a, b) => usage(b) - usage(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	const maxUsage = rows.length ? usage(rows[0]) : 0;
	if (maxUsage > 0) rows[0].isMostUsed = true;
	return rows;
}

export type PairingDeleteSummary = {
	key: string;
	label: string;
	isShared: boolean;
	/** Why this pairing cannot be deleted (most-used/active), or undefined when it can. */
	blocked?: string;
	/** What will be deleted locally. */
	localStatsRow: boolean;
	localSettingsRow: boolean;
	localHistoryRows: number;
	localBoardFile: boolean;
	localMapFile: boolean;
	/** What will be deleted from the PDS, with the exact rkeys. */
	pdsLayoutRkey?: string;
	pdsProgressRkey?: string;
	pdsSessionRkeys: string[];
	isMostUsed: boolean;
	isActive: boolean;
};

export function deleteConfirmationSummary(input: {
	key: string;
	report: PairingsReportRow | undefined;
	/** Fresh-pull sessions, for the exact rkeys the confirm must show. */
	sessions: SessionRow[];
	/** Local history rows, for the count. */
	history: SessionRow[];
	/** Local layout files this browser holds, for the shared-pairing surface. */
	boards: { id: string }[];
	maps: { id: string }[];
	/** What the page itself knows exists: explicit inputs, never derived from the report or the block. */
	hasLocalStats: boolean;
	hasLocalSettings: boolean;
	activeKey: string;
	mostUsedKey: string | undefined;
}): PairingDeleteSummary {
	const row = input.report;
	const isShared = input.key.startsWith(SHARED_PREFIX);
	const at = input.key.lastIndexOf("+");
	const geometryId = at < 0 ? input.key : input.key.slice(0, at);
	const keymapId = at < 0 ? "" : input.key.slice(at + 1);
	const localHistoryRows = input.history.filter((s) => s.layout === input.key).length;
	const pdsSessionRkeys = input.sessions.filter((s) => s.layout === input.key).map((s) => s.rkey);
	const blocked =
		input.key === input.activeKey ? "the layout on screen — never deleted" : input.key === input.mostUsedKey ? "the most-used layout — never deleted" : undefined;
	return {
		key: input.key,
		label: labelFor(input.key),
		isShared,
		blocked,
		localStatsRow: input.hasLocalStats,
		localSettingsRow: input.hasLocalSettings,
		localHistoryRows,
		localBoardFile: isShared && input.boards.some((b) => b.id === geometryId),
		localMapFile: isShared && input.maps.some((m) => m.id === keymapId),
		pdsLayoutRkey: isShared ? row?.layoutRkey : undefined,
		pdsProgressRkey: row?.progressRkey,
		pdsSessionRkeys,
		isMostUsed: row?.isMostUsed ?? false,
		isActive: input.key === input.activeKey,
	};
}

export type DeletionDeps = {
	deleteStats(key: string): Promise<void> | void;
	deleteSettings(key: string): Promise<void> | void;
	loadHistory(): Promise<SessionRow[]>;
	saveHistory(rows: SessionRow[]): Promise<void> | void;
	deleteRecord(collection: string, rkey: string): Promise<void> | void;
	loadSyncState(): Promise<SyncState>;
	saveSyncState(s: SyncState): Promise<void> | void;
	/** Shared pairing with local files: forget and delete them, so the pairing disappears from the
	 *  registry and the store together. */
	forgetGeometry(id: string): void;
	forgetKeymap(id: string): void;
	deleteBoard(id: string): Promise<void> | void;
	deleteMap(id: string): Promise<void> | void;
};

export type DeletionResult = { ok: boolean; problems: string[] };

/**
 * The delete flow. Each step reports its own failure: a PDS that refuses one record must not strand the
 * rest of the deletion, and the caller can show each problem instead of a blank failure. Local rows go
 * first, then the PDS records, then the bookkeeping purge — in that order, so a failure leaves the
 * pairing in a legible half-deleted state rather than a forked one. The most-used and active pairings
 * are refused outright.
 *
 * A shared pairing's local board/map files are deleted too (they are the local register of the shared
 * layout). An imported layout's local files are NEVER deleted — other pairings may still reference them.
 */
export async function deletePairingRecords(input: {
	key: string;
	report: PairingsReportRow | undefined;
	activeKey: string;
	mostUsedKey: string | undefined;
	sessions: SessionRow[];
	boards: { id: string }[];
	maps: { id: string }[];
}, deps: DeletionDeps): Promise<DeletionResult> {
	if (input.key === input.activeKey) throw new Error(`refusing to delete the layout on screen (${input.key})`);
	if (input.key === input.mostUsedKey) throw new Error(`refusing to delete the most-used layout (${input.key})`);
	const problems: string[] = [];
	const at = input.key.lastIndexOf("+");
	const geometryId = at < 0 ? input.key : input.key.slice(0, at);
	const keymapId = at < 0 ? "" : input.key.slice(at + 1);
	const isShared = input.key.startsWith(SHARED_PREFIX);
	const localBoard = isShared && input.boards.some((b) => b.id === geometryId);
	const localMap = isShared && input.maps.some((m) => m.id === keymapId);
	const sessionRkeys = input.sessions.filter((s) => s.layout === input.key).map((s) => s.rkey);
	const layoutRkey = isShared ? input.report?.layoutRkey : undefined;
	const progressRkey = input.report?.progressRkey;
	const purge = async (): Promise<void> => {
		const state = await deps.loadSyncState();
		if (state.progressSeen) delete state.progressSeen[input.key];
		delete state.progressRkeys[input.key];
		delete state.layoutRkeys[input.key];
		if (state.outbox) state.outbox = state.outbox.filter((item) => item.layout !== input.key);
		await deps.saveSyncState(state);
	};
	const step = async (label: string, fn: () => Promise<void> | void): Promise<void> => {
		try {
			await fn();
		} catch (err) {
			problems.push(`${label}: ${(err as Error).message}`);
		}
	};
	// (a) local rows
	await step("local stats", () => deps.deleteStats(input.key));
	await step("local settings", () => deps.deleteSettings(input.key));
	// (b) local history rows for the pairing
	await step("local history", async () => {
		const history = await deps.loadHistory();
		await deps.saveHistory(history.filter((row) => row.layout !== input.key));
	});
	// (c) shared layout's PDS record — never an imported layout's
	if (layoutRkey) await step("PDS layout record", () => deps.deleteRecord(LAYOUT, layoutRkey));
	// (d) the pairing's progress record
	if (progressRkey) await step("PDS progress record", () => deps.deleteRecord(PROGRESS, progressRkey));
	// (e) the fresh-pull session records for the pairing
	for (const rkey of sessionRkeys) await step(`PDS session ${rkey}`, () => deps.deleteRecord(SESSION, rkey));
	// (f) local board/map files: shared pairings only
	if (localBoard) await step("local board", async () => { deps.forgetGeometry(geometryId); await deps.deleteBoard(geometryId); });
	if (localMap) await step("local keymap", async () => { deps.forgetKeymap(keymapId); await deps.deleteMap(keymapId); });
	// (g) bookkeeping purge
	await step("bookkeeping purge", purge);
	return { ok: problems.length === 0, problems };
};
