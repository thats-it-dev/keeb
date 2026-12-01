// The pairings glue for the page: a read-only report refresh and the delete flow. Both gather the data
// the pure modules in pairings.ts need, so app-main stays small and the logic stays testable without a DOM.
// Nothing here decides anything the pure modules do not already own: this only loads, hands the same
// arguments through, and maps the results back onto the page's state.
import { buildPairingsReport, deletePairingRecords, deleteConfirmationSummary, labelFor, type PairingsReportRow, type PairingDeleteSummary, type DeletionResult } from "./pairings.ts";
import { loadStatsAll, loadSettingsAll, loadHistory, loadSyncState, saveSyncState, deleteStats, deleteSettings, saveHistory, loadBoards, loadMaps, loadStats, loadSettingsRaw, deleteBoard, deleteMap } from "../data/store.ts";
import { forgetGeometry } from "../data/geometries.ts";
import { forgetKeymap } from "../data/keymaps.ts";
import type { AccountPull } from "./account.ts";
import type { Geometry, Keymap } from "../keyboard/types.ts";
import type { SessionRow } from "../atproto/records.ts";

/** The confirm summary, computed once when the sheet opens — a fresh read of the store per pairing. */
export async function summarizePairing(input: {
	key: string;
	report: PairingsReportRow | undefined;
	pull: AccountPull | undefined;
	activeKey: string;
	mostUsedKey: string | undefined;
	otherKeys: string[];
}): Promise<PairingDeleteSummary> {
	const [stats, settingsRaw, boards, maps, history] = await Promise.all([
		loadStats(input.key), loadSettingsRaw(input.key), loadBoards(), loadMaps(), loadHistory(),
	]);
	return deleteConfirmationSummary({
		key: input.key,
		report: input.report,
		sessions: input.pull?.sessions ?? [],
		history,
		boards,
		maps,
		otherKeys: input.otherKeys,
		layoutRecords: (input.pull?.layouts ?? []).map((l) => l.rkey),
		hasLocalStats: Object.keys(stats).length > 0,
		hasLocalSettings: settingsRaw !== undefined,
		activeKey: input.activeKey,
		mostUsedKey: input.mostUsedKey,
	});
}

/** The page-side glue for the pairings section: the report refresh, the confirm sheet state and the
 *  deletion. The page wires the render and the sync; this owns the async half, mirroring orphan-control. */
export type PairingsControllerOptions = {
	account: { readPull(): Promise<AccountPull>; deleteRecord(collection: string, rkey: string): Promise<void> };
	activeKey(): string;
	/** The page's orphan scan, run after every deletion. */
	onOrphans(): void;
	/** Boards/maps/history replaced after a deletion, plus the note the page shows. */
	onDeleted(boards: Geometry[], maps: Keymap[], history: SessionRow[], note: string): void;
	changed: () => void;
};

export class PairingsController {
	report: PairingsReportRow[] | undefined;
	loading = false;
	summary: PairingDeleteSummary | undefined;
	confirmingKey: string | undefined;
	#lastPull: AccountPull | undefined;
	#deps: PairingsControllerOptions;

	constructor(deps: PairingsControllerOptions) {
		this.#deps = deps;
	}

	/** Fresh readPull + report rebuild. Never throws: a broken report is a note, not a crash. */
	async refresh(): Promise<void> {
		this.loading = true;
		this.#deps.changed();
		try {
			const result = await refreshPairings(this.#deps.account);
			if (result) {
				this.report = result.report;
				this.#lastPull = result.pull;
			}
		} finally {
			this.loading = false;
			this.#deps.changed();
		}
	}

	/** Compute the summary for one pairing and open the sheet. A failed pull leaves the sheet unopened. */
	async request(key: string): Promise<void> {
		let pull: AccountPull;
		try {
			pull = await this.#deps.account.readPull();
		} catch {
			return;
		}
		this.#lastPull = pull;
		this.summary = await summarizePairing({
			key,
			report: this.report?.find((r) => r.key === key),
			pull,
			activeKey: this.#deps.activeKey(),
			mostUsedKey: this.report?.find((r) => r.isMostUsed)?.key,
			otherKeys: (this.report ?? []).map((r) => r.key),
		});
		this.confirmingKey = key;
		this.#deps.changed();
	}

	/** Just close the sheet — the caller asserts nothing about the deletion. */
	close(): void {
		this.confirmingKey = undefined;
		this.summary = undefined;
		this.#deps.changed();
	}

	/** Run the deletion, re-load the post-state into the page, refresh the report and show the result. */
	async confirm(): Promise<void> {
		const key = this.confirmingKey;
		if (!key) return;
		const summary = this.summary;
		const mostUsedKey = this.report?.find((r) => r.isMostUsed)?.key;
		const row = this.report?.find((r) => r.key === key);
		const activeKey = this.#deps.activeKey();
		const pull = this.#lastPull;
		this.close();
		let note: string;
		const pds = (summary?.pdsLayoutRkeys.length ?? 0) + (summary?.pdsProgressRkey ? 1 : 0) + (summary?.pdsSessionRkeys.length ?? 0);
		const local = (summary?.localStatsRow ? 1 : 0) + (summary?.localSettingsRow ? 1 : 0) + (summary?.localHistoryRows ?? 0) + (summary?.localBoardFile ? 1 : 0) + (summary?.localMapFile ? 1 : 0);
		try {
			const { result } = await deletePairing({ key, report: row, pull, activeKey, mostUsedKey, otherKeys: (this.report ?? []).map((r) => r.key), deleteRecord: (c, r) => this.#deps.account.deleteRecord(c, r) });
			const label = summary?.label ?? labelFor(key);
			note = result.ok
				? `deleted ${label} — ${pds} PDS record${pds === 1 ? "" : "s"}, ${local} local row${local === 1 ? "" : "s"}`
				: `${label}: the deletion was incomplete — ${result.problems.join("; ")}`;
		} catch (err) {
			note = `delete failed: ${(err as Error).message}`;
		}
		const [boards, maps, history] = await Promise.all([loadBoards(), loadMaps(), loadHistory()]);
		this.#deps.onDeleted(boards, maps, history, note);
		this.#deps.onOrphans();
		await this.refresh();
	}
}

/**
 * The pairings report for the settings dialog, plus the pull it came from. Read-only: a refresh failure
 * is swallowed — the report is read-only sugar over the account, so a broken one must not crash the
 * page. On failure the caller keeps the last report or the empty state.
 */
export async function refreshPairings(account: { readPull(): Promise<AccountPull> }): Promise<{ report: PairingsReportRow[]; pull: AccountPull } | undefined> {
	try {
		const pull = await account.readPull();
		const [stats, settings, history] = await Promise.all([loadStatsAll(), loadSettingsAll(), loadHistory()]);
		const report = buildPairingsReport({
			stats,
			settings,
			history,
			progress: pull.progress,
			sessions: pull.sessions,
			layoutRkeys: pull.layoutRkeys,
			progressRkeys: pull.progressRkeys,
		});
		return { report, pull };
	} catch {
		return undefined;
	}
}

/**
 * Run one pairing's deletion and load the post-state: boards, maps and the cached history. Deps are the
 * store's functions passed through straight — the pure module owns the order and the refusal rules; this
 * only feeds it.
 */
export async function deletePairing(input: {
	key: string;
	report: PairingsReportRow | undefined;
	pull: AccountPull | undefined;
	activeKey: string;
	mostUsedKey: string | undefined;
	otherKeys: string[];
	deleteRecord: (collection: string, rkey: string) => Promise<void>;
}): Promise<{ result: DeletionResult }> {
	const [boards, maps] = await Promise.all([loadBoards(), loadMaps()]);
	const result = await deletePairingRecords(
		{
			key: input.key,
			report: input.report,
			activeKey: input.activeKey,
			mostUsedKey: input.mostUsedKey,
			sessions: input.pull?.sessions ?? [],
			boards,
			maps,
			otherKeys: input.otherKeys,
			layoutRecords: (input.pull?.layouts ?? []).map((l) => l.rkey),
		},
		{
			deleteStats,
			deleteSettings,
			loadHistory,
			saveHistory,
			deleteRecord: input.deleteRecord,
			loadSyncState,
			saveSyncState,
			forgetGeometry,
			forgetKeymap,
			deleteBoard,
			deleteMap,
		}
	);
	return { result };
}
