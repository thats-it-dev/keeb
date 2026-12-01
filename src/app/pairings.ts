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

/** A pairing key is `<geometry id>+<keymap id>`; either half can be shipped, imported or shared on its own. */
const halves = (key: string): [string, string] => {
	const at = key.lastIndexOf("+");
	return at < 0 ? [key, ""] : [key.slice(0, at), key.slice(at + 1)];
};
const isSharedId = (id: string): boolean => id.startsWith(SHARED_PREFIX);

/**
 * What deleting one pairing may take with it besides its own rows. A pairing does not own its halves: a
 * shared board or keymap goes only when no other known pairing still uses it, the shared layout's PDS
 * record goes only when neither half of any other pairing names it, and an imported or shipped half is
 * never touched. The confirm sheet and the deletion both read this one plan, so they cannot disagree.
 */
export function deletionPlan(input: {
	key: string;
	/** Every other pairing the device knows, the one on screen included. */
	otherKeys: string[];
	boards: { id: string }[];
	maps: { id: string }[];
	/** Layout record rkeys known to be on the PDS. */
	layoutRecords: string[];
}): { boardId?: string; mapId?: string; layoutRkeys: string[] } {
	const [geometryId, keymapId] = halves(input.key);
	const others = input.otherKeys.filter((k) => k !== input.key).map(halves);
	const boardFree = isSharedId(geometryId) && !others.some(([g]) => g === geometryId);
	const mapFree = isSharedId(keymapId) && !others.some(([, k]) => k === keymapId);
	const recordFree = (id: string) => isSharedId(id) && !others.some((h) => h.includes(id));
	const rkeys = [geometryId, keymapId].filter(recordFree).map((id) => id.slice(SHARED_PREFIX.length));
	return {
		boardId: boardFree && input.boards.some((b) => b.id === geometryId) ? geometryId : undefined,
		mapId: mapFree && input.maps.some((m) => m.id === keymapId) ? keymapId : undefined,
		layoutRkeys: [...new Set(rkeys)].filter((r) => input.layoutRecords.includes(r)),
	};
}

/** A pairing's display name: one rkey when both halves are the same shared layout, otherwise each half
 *  by name (the `import:` prefix is the file-import marker, not the name; a shared half shows its rkey). */
export function labelFor(key: string): string {
	const [geometry, keymap] = halves(key);
	if (isSharedId(geometry) && geometry === keymap) return `shared layout ${geometry.slice(SHARED_PREFIX.length)}`;
	const name = (id: string) => (isSharedId(id) ? `shared ${id.slice(SHARED_PREFIX.length)}` : id.replace(/^import:/, ""));
	return keymap ? `${name(geometry)} + ${name(keymap)}` : name(geometry);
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
	/** Why this pairing cannot be deleted (most-used/active), or undefined when it can. */
	blocked?: string;
	/** What will be deleted locally. */
	localStatsRow: boolean;
	localSettingsRow: boolean;
	localHistoryRows: number;
	localBoardFile: boolean;
	localMapFile: boolean;
	/** What will be deleted from the PDS, with the exact rkeys. */
	pdsLayoutRkeys: string[];
	pdsProgressRkey?: string;
	pdsSessionRkeys: string[];
	isMostUsed: boolean;
	isActive: boolean;
};

const knownLayoutRecords = (pulled: string[] | undefined, row: PairingsReportRow | undefined): string[] => [...(pulled ?? []), ...(row?.layoutRkey ? [row.layoutRkey] : [])];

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
	/** Every other pairing the device knows; a half one of them still uses is kept. */
	otherKeys?: string[];
	/** Layout record rkeys on the PDS, from the fresh pull. */
	layoutRecords?: string[];
	/** What the page itself knows exists: explicit inputs, never derived from the report or the block. */
	hasLocalStats: boolean;
	hasLocalSettings: boolean;
	activeKey: string;
	mostUsedKey: string | undefined;
}): PairingDeleteSummary {
	const row = input.report;
	const plan = deletionPlan({ key: input.key, otherKeys: [...(input.otherKeys ?? []), input.activeKey], boards: input.boards, maps: input.maps, layoutRecords: knownLayoutRecords(input.layoutRecords, row) });
	const localHistoryRows = input.history.filter((s) => s.layout === input.key).length;
	const pdsSessionRkeys = input.sessions.filter((s) => s.layout === input.key).map((s) => s.rkey);
	const blocked =
		input.key === input.activeKey ? "the layout on screen — never deleted" : input.key === input.mostUsedKey ? "the most-used layout — never deleted" : undefined;
	return {
		key: input.key,
		label: labelFor(input.key),
		blocked,
		localStatsRow: input.hasLocalStats,
		localSettingsRow: input.hasLocalSettings,
		localHistoryRows,
		localBoardFile: plan.boardId !== undefined,
		localMapFile: plan.mapId !== undefined,
		pdsLayoutRkeys: plan.layoutRkeys,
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
 * What goes besides the pairing's own rows is `deletionPlan`'s call: a shared half no other pairing uses,
 * and the shared layout's PDS record once nothing names it. Imported files are NEVER deleted.
 */
export async function deletePairingRecords(input: {
	key: string;
	report: PairingsReportRow | undefined;
	activeKey: string;
	mostUsedKey: string | undefined;
	sessions: SessionRow[];
	boards: { id: string }[];
	maps: { id: string }[];
	otherKeys?: string[];
	layoutRecords?: string[];
}, deps: DeletionDeps): Promise<DeletionResult> {
	if (input.key === input.activeKey) throw new Error(`refusing to delete the layout on screen (${input.key})`);
	if (input.key === input.mostUsedKey) throw new Error(`refusing to delete the most-used layout (${input.key})`);
	const problems: string[] = [];
	const plan = deletionPlan({ key: input.key, otherKeys: [...(input.otherKeys ?? []), input.activeKey], boards: input.boards, maps: input.maps, layoutRecords: knownLayoutRecords(input.layoutRecords, input.report) });
	const sessionRkeys = input.sessions.filter((s) => s.layout === input.key).map((s) => s.rkey);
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
	// (c) the shared layout's PDS record, once no other pairing names it — never an imported layout's
	for (const rkey of plan.layoutRkeys) await step(`PDS layout record ${rkey}`, () => deps.deleteRecord(LAYOUT, rkey));
	// (d) the pairing's progress record
	if (progressRkey) await step("PDS progress record", () => deps.deleteRecord(PROGRESS, progressRkey));
	// (e) the fresh-pull session records for the pairing
	for (const rkey of sessionRkeys) await step(`PDS session ${rkey}`, () => deps.deleteRecord(SESSION, rkey));
	// (f) local board/map files: shared halves nothing else uses
	const { boardId, mapId } = plan;
	if (boardId) await step("local board", async () => { deps.forgetGeometry(boardId); await deps.deleteBoard(boardId); });
	if (mapId) await step("local keymap", async () => { deps.forgetKeymap(mapId); await deps.deleteMap(mapId); });
	// (g) bookkeeping purge
	await step("bookkeeping purge", purge);
	return { ok: problems.length === 0, problems };
};
