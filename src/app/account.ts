import { auth } from "../atproto/auth.ts";
import { Sync, type SharedLayoutRow, type SyncState } from "../atproto/sync.ts";
import { keyChars, layoutRecord, SHARED_PREFIX, type SessionRow } from "../atproto/records.ts";
import { allGeometries } from "../data/geometries.ts";
import { allKeymaps } from "../data/keymaps.ts";
import { applyRemoteProgress, carryPairing, layoutKey, loadStats, loadSyncState, saveHistory, saveSyncState, type Settings } from "../data/store.ts";
import { adoptShared, sharedLayout, type Layouts } from "./boards.ts";
import type { Geometry, Keymap } from "../keyboard/types.ts";
import { mergeAll, type StatMap } from "../stats/stats.ts";

/** The page as the account layer sees it: read what is on screen, write back what the repo said. */
export type AccountHost = {
	read(): { geometryId: string; keymapId: string; targetCpm: number; keyboardOrder: boolean; realWords: boolean; stats: StatMap; sessions: SessionRow[]; layouts: Layouts };
	writeStats(stats: StatMap): void;
	writeSessions(sessions: SessionRow[]): void;
	writeLayouts(layouts: Layouts): void;
	writeGoal(targetCpm: number): void;
	/** The curriculum switches, adopted from a settings record. */
	writeCurriculum(curriculum: { keyboardOrder?: boolean; realWords?: boolean }): void;
	/** Re-read the current layout from storage; the engine holds its own copy of the stats. */
	reload(): void;
	/** Adopt a selection quietly, at boot, on Sync or on Publish. Await it when the writes
	 *  that follow must land on the newly selected layout's row: the promise settles once its row is loaded. */
	select(geometryId: string, keymapId: string): Promise<unknown> | void;
	/** Close the session that is open, so its characters reach the repo. */
	endSession(): Promise<void>;
	/** Something changed that the page must repaint. */
	invalidate(): void;
};

// SyncState lives in IndexedDB with everything else that has to survive a reload.
const syncStore = {
	load: () => loadSyncState(),
	// The store keeps one row; the spread is what makes it that row rather than a second one.
	save: async (s: SyncState) => saveSyncState(s),
};

/** The fresh pull, plus the rkey maps the pull wrote into the store. Read-only: no adopt, no push. */
export type AccountPull = {
	settings: Partial<Settings>;
	settingsAt: number;
	progress: Record<string, StatMap>;
	sessions: SessionRow[];
	layouts: SharedLayoutRow[];
	layoutRkeys: Record<string, string>;
	progressRkeys: Record<string, string>;
};

/** The signed-in account, and the one line the sync layer is allowed to say out loud. */
export class Account {
	did = "";
	note = "";
	handle = "";
	#sync: Sync | undefined;
	// Nonzero while syncNow is writing an adopted record through the host, and counting rather than a flag:
	// two overlapping syncs must not have the shallower one's finally clear the deeper one's shield. The
	// host's write callbacks persist what they are given, and persisting is also how a local edit
	// announces itself — but nothing the account just handed us is a local edit, and echoing it back
	// mid-adopt pushes a half-applied record with a fresh timestamp that wins the next direction check.
	#adopting = 0;

	// The second argument exists for the tests: an Account can be pointed at a Sync over a fake PDS
	// without inventing an auth session. boot() ignores it and builds its own from whatever auth says.
	constructor(readonly host: AccountHost, sync?: Sync) {
		this.#sync = sync;
	}

	get connected(): boolean {
		return this.#sync !== undefined;
	}

	// Restore a session if this browser has one, and finish a sign-in redirect if one is in flight.
	async boot(): Promise<void> {
		try {
			const { session: s, fresh } = await auth.session();
			if (!s) return;
			this.did = s.did;
			this.#sync = new Sync(s, syncStore);
			// A fresh login adopts right away: the point of the flow is that the learner opens this device
			// already on the account's layout, goal, switches and progress. A plain boot stays adapt=false,
			// which is what keeps a reload from yanking the board mid-typing.
			await this.syncNow(fresh);
		} catch (err) {
			this.note = (err as Error).message;
		}
		this.host.invalidate();
	}

	async signIn(): Promise<void> {
		this.note = "";
		try {
			// One call, one authorisation request: asking twice would replace the PKCE state in storage and
			// the callback would no longer match the URL the browser was sent to.
			const url = await auth.authorizeUrl(this.handle);
			location.assign(url);
		} catch (err) {
			this.note = (err as Error).message;
		}
		this.host.invalidate();
	}

	async signOut(): Promise<void> {
		await this.host.endSession();
		await auth.signOut();
		this.did = "";
		this.#sync = undefined;
		this.note = "signed out; progress stays on this device";
		this.host.invalidate();
	}

	/**
	 * The learner edited a setting on screen. Send just the settings record — no pull, no flush — so a goal
	 * change reaches the account the moment the field blurs instead of waiting for someone to press Sync.
	 */
	async settingsChanged(): Promise<void> {
		const sync = this.#sync;
		if (!sync || this.#adopting) return;
		const now = this.host.read();
		try {
			await sync.pushSettings({ geometry: now.geometryId, keymap: now.keymapId, targetCpm: now.targetCpm, keyboardOrder: now.keyboardOrder, realWords: now.realWords }, Date.now());
		} catch (err) {
			this.note = `settings not sent: ${(err as Error).message}`;
			this.host.invalidate();
		}
	}

	/** Bring the account and this browser into line, in whichever direction each piece is newer. */
	async syncNow(adapt = true, excludeLayouts: string[] = []): Promise<void> {
		const sync = this.#sync;
		if (!sync) return;
		const h = this.host;
		this.note = "";
		const read = h.read();
		const notes: string[] = [];
		// Which side has the settings edit. Both start at zero so a pull that throws leaves the push path
		// exactly as it was — an unreachable PDS must not strand a queued local change.
		let settingsAt = 0;
		let settingsLocalAt = 0;
		let adoptedSettings = false;
		try {
			const pulled = await sync.pull();
			const { settings, progress, sessions, layouts } = pulled;
			settingsAt = pulled.settingsAt;
			settingsLocalAt = pulled.settingsLocalAt;
			// Shared boards land before anything reads the settings record: the account may name a layout this
			// browser has never seen, and the adoption check below only accepts an id it can resolve.
			let adopted = read.layouts;
			for (const row of layouts) adopted = await adoptShared(row, adopted);
			if (adopted.boards.length !== read.layouts.boards.length || adopted.maps.length !== read.layouts.maps.length) h.writeLayouts(adopted);
			// A publish passes the orphan pairing as excluded: the pull carries its stale session rows from the
			// record this device just replaced, and those must not come back down into the history cache.
			const visible = sessions.filter((s) => !excludeLayouts.includes(s.layout));
			await saveHistory(visible);
			h.writeSessions(visible);
			// Adopt first, not after the fold: the record may name the layout whose stats this device
			// should read, so the fold has to run under the adopted key. On a plain boot (adapt=false) the
			// layout is left alone, which is what keeps a reload from yanking the board mid-typing. And only
			// adopt when the record is genuinely newer than this device's last edit — otherwise the stale
			// record clobbers a fresh goal and the clobbered value is pushed straight back, which is how a
			// changed goal never synced.
			if (adapt && settingsAt > settingsLocalAt && (settings.geometry || settings.keymap || settings.targetCpm || typeof settings.keyboardOrder === "boolean" || typeof settings.realWords === "boolean")) try {
				const now = h.read();
				// An id this browser cannot resolve is skipped, not adopted: the account may name a board whose
				// file never arrived, and selecting it would render a page with no keys on it.
				const g = settings.geometry && allGeometries().some((x) => x.id === settings.geometry) ? settings.geometry : now.geometryId;
				const k = settings.keymap && allKeymaps().some((x) => x.id === settings.keymap) ? settings.keymap : now.keymapId;
				// The one thing the adopt must never do is strand the device's own typed progress. A device
				// with local stats for the layout it opened on keeps that layout — the numbers and the board
				// both belong to this device, and the adopt would leave them behind a board this device may
				// never select again. The fold still runs, under this layout.
				const leaving = g !== now.geometryId || k !== now.keymapId;
				const localProgress = Object.keys(now.stats).length > 0;
				if (!(leaving && localProgress)) {
					this.#adopting += 1;
					try {
						// Select first, and await the load of its row: the writes below persist the whole live
						// state, so until the new layout's own values are on screen they would carry the switches
						// of the layout being left into the row being adopted into.
						if (g !== now.geometryId || k !== now.keymapId) await h.select(g, k);
						if (settings.targetCpm) h.writeGoal(settings.targetCpm);
						// Only switch values the record actually carries: a record predating the switches has no
						// opinion about them, and calling writeCurriculum would persist this device's other-layout
						// values into the newly selected layout's row.
						if (typeof settings.keyboardOrder === "boolean" || typeof settings.realWords === "boolean") h.writeCurriculum({ keyboardOrder: settings.keyboardOrder, realWords: settings.realWords });
						if (g === now.geometryId && k === now.keymapId) h.reload();
						adoptedSettings = true;
						// This device now stands where the record stands; the trailing push is skipped even when it
						// did, because it would read a page mid-reload and push the mix the record is being applied to.
						await sync.stampSettings(settingsAt);
					} finally {
						this.#adopting -= 1;
					}
				}
			} catch (err) {
				// The adopt is a convenience, not the point: a failure here must not strand the fold, which
				// merges the account's progress into the layout on screen. The device keeps what it had.
				notes.push(`adopt failed: ${(err as Error).message}`);
			}
			// Fold the progress record under whatever layout is on screen now — adopted on a fresh login,
			// or the plain local one otherwise.
			const foldRead = h.read();
			const key = layoutKey(foldRead.geometryId, foldRead.keymapId);
			const remote = progress[key];
			if (remote) {
				// Only what the record has learned since the last fold counts. It carries this browser's own
				// pushed numbers, so folding it in whole added our strokes to our strokes — once per sync. The
				// memory of what was already folded lives in the sync row, which store.ts reads and writes in
				// the same transaction as the stats.
				const before = JSON.stringify(h.read().stats);
				h.writeStats(await applyRemoteProgress(key, remote));
				if (JSON.stringify(h.read().stats) !== before) h.reload();
			}
		} catch (err) {
			// A failed read must not cancel the writes below. The reason this device has anything queued is
			// that a write failed earlier; if the read had to succeed first, an unreachable PDS would strand the
			// outbox forever.
			notes.push(`read failed: ${(err as Error).message}`);
		}
		const after = h.read();
		if (!adoptedSettings && settingsLocalAt >= settingsAt) {
			try {
				await sync.pushSettings({ geometry: after.geometryId, keymap: after.keymapId, targetCpm: after.targetCpm, keyboardOrder: after.keyboardOrder, realWords: after.realWords }, Date.now());
			} catch (err) {
				notes.push(`settings not sent: ${(err as Error).message}`);
			}
		}
		const queued = await sync.flush(Date.now());
		this.note = [...notes, queued.error ?? (queued.sent ? `${queued.sent} session(s) sent` : "up to date")].join(" · ");
		h.invalidate();
	}

	/**
	 * Publish the layout on screen, then adopt the record this device just wrote. Adopting is not a courtesy
	 * to the other browser: without it this one keeps typing under `import:whatever` while the account says
	 * `shared:<rkey>`, and the two never recognize each other again.
	 */
	async publish(g: Geometry, keymap: Keymap, keys: { id: string; char: string }[]): Promise<void> {
		const sync = this.#sync;
		if (!sync) return;
		this.note = "";
		try {
			const now = this.host.read();
			const layout = sharedLayout(g, keymap, keys);
			const rkey = await sync.pushLayout(layoutKey(now.geometryId, now.keymapId), layoutRecord(g.name, g.source, g, keyChars(keymap, keys), { layerNames: layout.layerNames, layerKeys: layout.layerKeys }));
			const withShared = await adoptShared({ rkey, layout } satisfies SharedLayoutRow, now.layouts);
			if (withShared.boards.length !== now.layouts.boards.length || withShared.maps.length !== now.layouts.maps.length) this.host.writeLayouts(withShared);
			const id = SHARED_PREFIX + rkey;
			const sharedKey = id + "+" + id;
			const localKey = layoutKey(now.geometryId, now.keymapId);
			// Republish: the target identity is already the live key — skip the move entirely.
			// A second publish of the same local pairing lands on the record, and the row, of the first: the
			// numbers already typed under the shared pairing are merged with, never replaced by, the local ones.
			if (sharedKey !== localKey) {
				await carryPairing(sharedKey, localKey, mergeAll(await loadStats(sharedKey), now.stats), { geometry: id, keymap: id, targetCpm: now.targetCpm, keyboardOrder: now.keyboardOrder, realWords: now.realWords });
			}
			// Await the load: the page shows the adopted layout, and the writes below — the session and the
			// trailing sync — must land on its row.
			await this.host.select(id, id);
			// The open session closes under the shared pairing, so its record lands on that key — but only
			// with numbers to carry; an empty session record is pointless to push.
			if (Object.keys(this.host.read().stats).length) await this.host.endSession();
			await this.syncNow(false, sharedKey === localKey ? [] : [localKey]);
			this.note = "layout published";
			// Progress only travels with a session; carried numbers with no session open would wait for the next one.
			const carried = this.host.read().stats;
			if (sharedKey !== localKey && Object.keys(carried).length) await sync.pushProgress(sharedKey, carried, Date.now()).catch((err: Error) => (this.note = `layout published · progress not sent: ${err.message}`));
		} catch (err) {
			this.note = `layout not published: ${(err as Error).message}`;
		}
		this.host.invalidate();
	}

	/** A fresh read-only pull against the PDS: the data, plus the rkey maps the pull wrote into the store. No adopt, no push. */
	async readPull(): Promise<AccountPull> {
		const sync = this.#sync;
		if (!sync) return { settings: {}, settingsAt: 0, progress: {}, sessions: [], layouts: [], layoutRkeys: {}, progressRkeys: {} };
		const pulled = await sync.pull();
		// The pull saves the maps into the store; the maps read back here are what the saved row holds.
		const state = await loadSyncState();
		return {
			settings: pulled.settings,
			settingsAt: pulled.settingsAt,
			progress: pulled.progress,
			sessions: pulled.sessions,
			layouts: pulled.layouts,
			layoutRkeys: state.layoutRkeys,
			progressRkeys: state.progressRkeys,
		};
	}

	/** Delete one record. The caller reports the failure itself; a missing record is not an error. */
	async deleteRecord(collection: string, rkey: string): Promise<void> {
		const sync = this.#sync;
		if (!sync) return;
		await sync.deleteRecord(collection, rkey);
	}

	/** One practice session, queued for the repo. Returns the line the learner should be told. */
	async pushSession(session: { chars: number; errors: number; ms: number; stats: StatMap }): Promise<{ sent?: number; error?: string }> {
		if (!this.#sync) return {};
		const { geometryId, keymapId } = this.host.read();
		return this.#sync.pushSession(layoutKey(geometryId, keymapId), session, Date.now());
	}
}
