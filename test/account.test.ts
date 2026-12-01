// Which side wins a settings sync, with the page attached. The Sync here is real, over a fake PDS;
// the host is a stand-in for app-main that records the order the account's write callbacks arrive in.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LAYOUT, PROGRESS, SESSION, SETTINGS } from "../src/atproto/lexicons.ts";
import { Sync, emptyState, type SyncState, type SyncStore } from "../src/atproto/sync.ts";
import { Account, type AccountHost } from "../src/app/account.ts";
import type { Session } from "../src/atproto/auth.ts";
import { DEFAULT_SETTINGS, type Settings } from "../src/data/store.ts";
import type { SessionRow } from "../src/atproto/records.ts";
import { GO60 } from "../src/data/go60.ts";
import { keymapById } from "../src/data/keymaps.ts";
import { resolve } from "../src/keyboard/resolve.ts";
import { mergeAll, type StatMap } from "../src/stats/stats.ts";

// syncNow caches pulled sessions into IndexedDB; there is none in a node test and this is not the
// behavior under review. Everything else store.ts does here is pure object work. applyRemoteProgress
// is mocked too: it merges under an IndexedDB row, which is store.ts's own contract, and the fold key
// — and the local stats a write returns — are what this file needs to see. The mock merges the page's
// own state, which is the honest shape of the real contract for an unseen fold (growth == remote).
const foldKeys = vi.hoisted(() => [] as string[]);
const foldState = vi.hoisted(() => ({ getStats: undefined as (() => StatMap) | undefined }));
// Publish: the carry's target row, stashed so the page can turn over to the carried settings the way
// the real IndexedDB load does — the test pins the contract, not IndexedDB.
const carryCalls = vi.hoisted(() => [] as { targetKey: string; orphanKey: string; mergedStats: StatMap; carriedSettings: Settings | undefined }[]);
// Stats rows the shared pairing already holds before a publish, by key; empty unless a test seeds one.
const storedStats = vi.hoisted(() => new Map<string, StatMap>());
const carryRows = vi.hoisted(() => new Map<string, Settings>());
// The carry's per-test memStore state, pinned in each publish test before the publish: the mock applies
// the real carryPairing's outbox/layoutRkeys effects against this object, so the phantom-purge and outbox
// tests see exactly what the transaction writes. Rows are IndexedDB-only and left to the carryRows stash.
const carryStore = vi.hoisted(() => ({ state: undefined as SyncState | undefined }));
// History cache capture: the mocked saveHistory records what it was asked to cache, one array per call,
// so a publish test can see what the trailing sync brought back down and what it kept out.
const savedHistory = vi.hoisted(() => [] as SessionRow[][]);
vi.mock("../src/data/store.ts", async (importOriginal) => {
	const real = await importOriginal<typeof import("../src/data/store.ts")>();
	return {
		...real,
		saveHistory: async (rows: SessionRow[]) => {
			savedHistory.push([...rows]);
		},
		saveBoard: async () => undefined,
		saveMap: async () => undefined,
		applyRemoteProgress: async (key: string, remote: StatMap) => {
			foldKeys.push(key);
			return mergeAll(foldState.getStats?.() ?? {}, remote);
		},
		// The one mock the publish block pins: the real carryPairing's effects over the memStore state —
		// outbox rows rewritten from the orphan to the target, the orphan's bookkeeping dropped and the
		// settings memory stamped, as the real transaction does. The carried settings are stashed so the
		// fake host's select lands them, as app-main's load would.
		carryPairing: async (targetKey: string, orphanKey: string, mergedStats: StatMap, carriedSettings: Settings | undefined) => {
			carryCalls.push({ targetKey, orphanKey, mergedStats, carriedSettings });
			if (carriedSettings) carryRows.set(targetKey, carriedSettings);
			const state = carryStore.state;
			if (!state || orphanKey === targetKey) return;
			if (state.outbox.some((x) => x.layout === orphanKey)) state.outbox = state.outbox.map((x) => (x.layout === orphanKey ? { ...x, layout: targetKey } : x));
			delete state.progressRkeys[orphanKey];
			if (state.progressSeen) delete state.progressSeen[orphanKey];
			state.settingsLocalAt = Math.round(Date.now() / 1000);
		},
		loadStats: async (key: string) => storedStats.get(key) ?? {},
	};
});

const DID = "did:plc:example1234567890abcdefgh";

function fakePds(rows: Record<string, { uri: string; value: Record<string, unknown> }[]>) {
	const puts: { collection: string; rkey: string; record: Record<string, unknown> }[] = [];
	// Copies of the seeded rows; every putRecord is appended here too, so a pull that runs after a push
	// sees that push — the fake PDS behaves like a repo that actually stored the write.
	const served: Record<string, { uri: string; value: Record<string, unknown> }[]> = {};
	for (const [collection, list] of Object.entries(rows)) served[collection] = [...list];
	const session: Session = {
		did: DID,
		async fetchHandler(pathname, init) {
			const [full, query] = pathname.split("?");
			const path = full!.replace(/^\/xrpc\//, "");
			if (path === "com.atproto.repo.listRecords") {
				const params = Object.fromEntries(new URLSearchParams(query ?? ""));
				return json({ records: served[params.collection!] ?? [] });
			}
			if (path === "com.atproto.repo.putRecord") {
				const body = JSON.parse(String(init?.body)) as { collection: string; rkey: string; record: Record<string, unknown> };
				puts.push(body);
				(served[body.collection] ??= []).push({ uri: `at://${DID}/${body.collection}/${body.rkey}`, value: body.record });
				return json({ uri: `at://${DID}/${body.collection}/${body.rkey}` });
			}
			return json({}, 400);
		},
	};
	return { session, puts };
}

const json = (value: unknown, status = 200) => ({ ok: status < 400, status, json: async () => value }) as Response;

const memStore = (initial: SyncState = emptyState()): SyncStore & { state: SyncState } => {
	const box = { state: initial };
	return {
		get state() {
			return box.state;
		},
		load: async () => box.state,
		save: async (s) => {
			box.state = s;
		},
	};
};

/** A page wired like app-main's host: each write persists the whole live state, under the key of the
 *  layout on screen at the moment of the write, and select reloads the fields from the new layout's row —
 *  which is what makes a write aimed at a half-loaded layout detectable. */
function fakeHost(start: { geometry: string; keymap: string; targetCpm: number; keyboardOrder: boolean; realWords: boolean }) {
	const log: string[] = [];
	const statsWrites: StatMap[] = [];
	const sessionsWrites: SessionRow[][] = [];
	const rows: Record<string, { geometry: string; keymap: string; targetCpm: number; keyboardOrder: boolean; realWords: boolean }> = { "go60+qwerty": { ...start }, "corne+workman": { geometry: "corne", keymap: "workman", targetCpm: 300, keyboardOrder: false, realWords: true } };
	let account: Account;
	const state = { geometryId: start.geometry, keymapId: start.keymap, targetCpm: start.targetCpm, keyboardOrder: start.keyboardOrder, realWords: start.realWords, stats: {} as StatMap, sessions: [] as SessionRow[] };
	// The mocked fold reads the page's own stats — exactly what the real IndexedDB-backed merge would see.
	foldState.getStats = () => state.stats;
	const persist = () => {
		rows[`${state.geometryId}+${state.keymapId}`] = { geometry: state.geometryId, keymap: state.keymapId, targetCpm: state.targetCpm, keyboardOrder: state.keyboardOrder, realWords: state.realWords };
		void account.settingsChanged(); // what app-main's #saveSettings does after writing the row
	};
	const h: AccountHost = {
		read: () => ({ ...state, layouts: { boards: [], maps: [] } }),
		writeStats: (stats: StatMap) => {
			state.stats = stats;
			statsWrites.push(stats);
		},
		writeSessions: (sessions) => {
			sessionsWrites.push([...sessions]);
			state.sessions = sessions;
		},
		writeLayouts: () => undefined,
		writeGoal: (cpm) => {
			state.targetCpm = cpm;
			log.push("writeGoal");
			persist();
		},
		writeCurriculum: (curriculum) => {
			state.keyboardOrder = curriculum.keyboardOrder ?? state.keyboardOrder;
			state.realWords = curriculum.realWords ?? state.realWords;
			log.push("writeCurriculum");
			persist();
		},
		reload: () => log.push("reload"),
		select: (g, k) => {
			state.geometryId = g;
			state.keymapId = k;
			log.push("select");
			// Like app-main, the row's load resolves after a storage trip: a write that skips awaiting
			// select lands before these fields turn over, and lands the wrong layout's values on the new row.
			return Promise.resolve().then(() => {
				const key = `${g}+${k}`;
				const carried = carryRows.get(key);
				const row = rows[key] ?? (carried ? { geometry: carried.geometry, keymap: carried.keymap, targetCpm: carried.targetCpm, keyboardOrder: carried.keyboardOrder, realWords: carried.realWords } : undefined);
				state.targetCpm = row?.targetCpm ?? DEFAULT_SETTINGS.targetCpm;
				state.keyboardOrder = row?.keyboardOrder ?? DEFAULT_SETTINGS.keyboardOrder;
				state.realWords = row?.realWords ?? DEFAULT_SETTINGS.realWords;
			});
		},
		endSession: async () => undefined,
		invalidate: () => undefined,
	};
	return { host: h, log, rows, statsWrites, sessionsWrites, attach: (a: Account) => (account = a), state };
}

const at = () => Math.round(Date.now() / 1000);

describe("account settings sync", () => {
	it("adopts a newer record onto the layout it selects, before writing its numbers, and echoes nothing", async () => {
		const stamp = at();
		const { session, puts } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "corne", keymap: "workman", targetCpm: 240, keyboardOrder: true, realWords: false, updatedAt: stamp } }],
		});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		await account.syncNow();
		// Select first, then write — so the adopted goal persists under the NEW layout's row.
		expect(page.log.slice(0, 3)).toEqual(["select", "writeGoal", "writeCurriculum"]);
		expect(page.rows["corne+workman"]).toMatchObject({ targetCpm: 240, keyboardOrder: true });
		expect(page.rows["go60+qwerty"]!.targetCpm).toBe(200); // the row being left keeps its own goal
		// No echo: neither mid-adopt nor the trailing push may PUT a settings record this sync just applied.
		expect(puts.filter((p) => p.collection === SETTINGS)).toEqual([]);
		expect(store.state.settingsLocalAt).toBe(stamp);
	});

	it("pushes a newer local edit instead of adopting the stale record", async () => {
		const { session, puts } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "go60", keymap: "qwerty", targetCpm: 150, keyboardOrder: false, realWords: false, updatedAt: at() - 3600 } }],
		});
		const store = memStore();
		store.state.settingsLocalAt = at(); // the learner changed the goal on this device an hour later
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 250, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		await account.syncNow();
		expect(page.log).toEqual([]); // nothing was adopted over the local value
		const sent = puts.filter((p) => p.collection === SETTINGS);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.record).toMatchObject({ targetCpm: 250 });
	});

	it("an edit made while the sync page is open pushes once and is not echoed twice", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		await account.syncNow(); // boot: no record yet, the trailing push creates one
		await account.settingsChanged(); // the learner blurs the goal field
		const sent = puts.filter((p) => p.collection === SETTINGS);
		expect(sent).toHaveLength(2);
		expect(sent[1]!.record.targetCpm).toBe(200);
	});

	it("a record predating the switches carries no opinion about them and writes no curriculum", async () => {
		const stamp = at();
		const { session, puts } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "corne", keymap: "workman", targetCpm: 240, updatedAt: stamp } }],
		});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		await account.syncNow();
		expect(page.log).toEqual(["select", "writeGoal"]); // writeCurriculum is not called for absent fields
		expect(page.rows["corne+workman"]!.targetCpm).toBe(240);
		expect(page.rows["corne+workman"]).toMatchObject({ keyboardOrder: false, realWords: true }); // the row's own switches survive the adopt
		expect(puts.filter((p) => p.collection === SETTINGS)).toEqual([]);
	});
});

describe("fresh login", () => {
	it("adopts the record and folds progress under the adopted layout", async () => {
		const stamp = at();
		const { session, puts } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "corne", keymap: "workman", targetCpm: 240, keyboardOrder: true, realWords: false, updatedAt: stamp } }],
			[PROGRESS]: [{ uri: `at://${DID}/${PROGRESS}/5555`, value: { $type: PROGRESS, layout: "corne+workman", stats: [{ keyId: "a", ttMs16: 3200, bestMs16: 2800, samples: 40, errors: 1 }], updatedAt: stamp } }],
		});
		const store = memStore();
		foldKeys.length = 0;
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		await account.syncNow(true); // the shape a fresh login passes
		// The fold runs under the LAYOUT ADOPTED BY THIS SYNC, not the one the device opened on.
		expect(foldKeys).toEqual(["corne+workman"]);
		expect(page.statsWrites).toHaveLength(1);
		expect(page.statsWrites[0]).toEqual({ a: { ttMs16: 3200, bestMs16: 2800, samples: 40, errors: 1 } });
		expect(page.log.slice(0, 3)).toEqual(["select", "writeGoal", "writeCurriculum"]);
		expect(page.rows["corne+workman"]).toMatchObject({ targetCpm: 240, keyboardOrder: true });
		// No echo: the record this sync just applied is not PUT back.
		expect(puts.filter((p) => p.collection === SETTINGS)).toEqual([]);
	});

	it("a plain boot leaves the layout alone but still folds progress under the current one", async () => {
		const stamp = at();
		const { session } = fakePds({
			[PROGRESS]: [{ uri: `at://${DID}/${PROGRESS}/5555`, value: { $type: PROGRESS, layout: "go60+qwerty", stats: [{ keyId: "b", ttMs16: 12, bestMs16: 12, samples: 1, errors: 0 }], updatedAt: stamp } }],
		});
		const store = memStore();
		foldKeys.length = 0;
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		await account.syncNow(false); // what boot passes for a stored session
		expect(foldKeys).toEqual(["go60+qwerty"]);
		expect(page.statsWrites[0]).toMatchObject({ b: expect.objectContaining({ samples: 1 }) });
		expect(page.log).toContain("reload"); // the merged stats reload onto the live page
		expect(page.log).not.toContain("select"); // no layout adopted on a plain boot
	});

	it("never strands the device's own typed progress: a device with local stats keeps its layout", async () => {
		const stamp = at();
		const { session } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "corne", keymap: "workman", targetCpm: 240, keyboardOrder: true, realWords: false, updatedAt: stamp } }],
			[PROGRESS]: [
				{ uri: `at://${DID}/${PROGRESS}/5555`, value: { $type: PROGRESS, layout: "corne+workman", stats: [{ keyId: "a", ttMs16: 3200, bestMs16: 2800, samples: 40, errors: 1 }], updatedAt: stamp } },
				{ uri: `at://${DID}/${PROGRESS}/4444`, value: { $type: PROGRESS, layout: "go60+qwerty", stats: [{ keyId: "b", ttMs16: 100, bestMs16: 100, samples: 5, errors: 0 }], updatedAt: stamp } },
			],
		});
		const store = memStore();
		foldKeys.length = 0;
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		// The device typed on go60+qwerty before signing in. Those numbers live in the page's own
		// state; an adopt onto the account's layout would throw them away behind a board the device
		// may never select again.
		page.state.stats = { a: { ttMs16: 3500, bestMs16: 2900, samples: 25, errors: 2 } };
		await account.syncNow(true); // the shape a fresh login passes
		expect(page.log).not.toContain("select"); // the adopt keeps the device on its own layout
		expect(foldKeys).toEqual(["go60+qwerty"]); // the fold runs under the layout that is on screen
		// The device's own typed numbers survive the fold: the local sample count is still there, the
		// record's growth is folded in beside it.
		expect(page.state.stats.a?.samples).toBe(25);
		expect(page.state.stats.b?.samples).toBe(5);
		expect(page.rows["go60+qwerty"]).toMatchObject({ targetCpm: 200 }); // the local goal is untouched
	});

	it("keeps the fold alive when the adopt fails", async () => {
		const stamp = at();
		const { session } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "corne", keymap: "workman", targetCpm: 240, keyboardOrder: true, realWords: false, updatedAt: stamp } }],
			[PROGRESS]: [{ uri: `at://${DID}/${PROGRESS}/5555`, value: { $type: PROGRESS, layout: "corne+workman", stats: [{ keyId: "a", ttMs16: 3200, bestMs16: 2800, samples: 40, errors: 1 }], updatedAt: stamp } }],
		});
		const store = memStore();
		foldKeys.length = 0;
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 200, keyboardOrder: false, realWords: false });
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		// A select that rejects: the row load fails and the adopt dies part-way, after the ids moved.
		// The fold must still merge the account's progress into the layout on screen.
		page.host.select = (g, k) => {
			page.state.geometryId = g;
			page.state.keymapId = k;
			return Promise.reject(new Error("row load failed"));
		};
		await account.syncNow(true);
		expect(account.note).toContain("adopt failed"); // the failure is reported, not swallowed
		expect(page.log).not.toContain("writeGoal"); // the failed adopt never writes
		expect(foldKeys).toEqual(["corne+workman"]); // the fold still runs under the layout on screen
		expect(page.state.stats.a?.samples).toBe(40); // the record's numbers, merged in
	});
});

describe("publish", () => {
	// The carry's per-test pins are cleared between tests so no state can leak from one test to the next.
	beforeEach(() => {
		carryCalls.length = 0;
		carryRows.clear();
		carryStore.state = undefined;
		savedHistory.length = 0;
	});

	// The publish call site: the resolved keys of the layout on screen, exactly what app-main hands over.
	const publishResolved = () => {
		const r = resolve(GO60, keymapById("qwerty"));
		return { g: GO60, keymap: keymapById("qwerty"), keys: r.keys.map((k) => ({ id: k.id, char: k.char })) };
	};

	it("carries the local pairing's stats into the shared identity, moved not duplicated", async () => {
		carryCalls.length = 0;
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 }, b: { ttMs16: 900, bestMs16: 800, samples: 2, errors: 0 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		const sharedKey = `shared:${rkey}+shared:${rkey}`;
		expect(carryCalls).toHaveLength(1);
		const carried = carryCalls[0]!;
		expect(carried.targetKey).toBe(sharedKey);
		expect(carried.orphanKey).toBe("go60+qwerty");
		expect(carried.mergedStats).toEqual(page.state.stats);
		expect(account.note).toBe("layout published");
	});

	it("carries the local pairing's settings into the shared identity, renamed to it", async () => {
		carryCalls.length = 0;
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		expect(carryCalls).toHaveLength(1);
		expect(carryCalls[0]!.carriedSettings).toEqual({ geometry: `shared:${rkey}`, keymap: `shared:${rkey}`, targetCpm: 240, keyboardOrder: true, realWords: false });
	});

	it("ends the live session, and the session record lands under the shared pairing", async () => {
		carryCalls.length = 0;
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		let ended = false;
		// app-main's wiring: the open session closes, and its record goes out under the layout on screen.
		page.host.endSession = async () => {
			ended = true;
			await account.pushSession({ chars: 120, errors: 3, ms: 9000, stats: page.state.stats });
		};
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		const sharedKey = `shared:${rkey}+shared:${rkey}`;
		expect(ended).toBe(true);
		const sessionPut = puts.find((p) => p.collection === SESSION);
		expect(sessionPut).toBeDefined();
		expect(sessionPut!.record.layout).toBe(sharedKey);
	});

	it("pushes the settings record with shared ids and carried values after publish", async () => {
		carryCalls.length = 0;
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		const sharedId = `shared:${rkey}`;
		const settingsPuts = puts.filter((p) => p.collection === SETTINGS);
		expect(settingsPuts).toHaveLength(1);
		expect(settingsPuts[0]!.record).toMatchObject({ geometry: sharedId, keymap: sharedId, targetCpm: 240, keyboardOrder: true, realWords: false });
	});

	it("republish: the carry is skipped and the session lands under the shared pairing", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		store.state.layoutRkeys = { "shared:abc123+shared:abc123": "abc123" };
		const page = fakeHost({ geometry: "shared:abc123", keymap: "shared:abc123", targetCpm: 300, keyboardOrder: true, realWords: false });
		page.rows["shared:abc123+shared:abc123"] = { geometry: "shared:abc123", keymap: "shared:abc123", targetCpm: 300, keyboardOrder: true, realWords: false };
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		page.host.endSession = async () => {
			await account.pushSession({ chars: 120, errors: 3, ms: 9000, stats: page.state.stats });
		};
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const sharedKey = "shared:abc123+shared:abc123";
		expect(carryCalls).toHaveLength(0);
		const sessionPut = puts.find((p) => p.collection === SESSION);
		expect(sessionPut).toBeDefined();
		expect(sessionPut!.record.layout).toBe(sharedKey);
		expect(store.state.layoutRkeys[sharedKey]).toBe("abc123");
		expect("go60+qwerty" in store.state.layoutRkeys).toBe(false);
		// The republish has nothing to exclude: the fresh session record the publish just pushed must still
		// land in the history cache and on the page, not be filtered out along with the orphan pairing's rows.
		expect(savedHistory).toHaveLength(1);
		expect(savedHistory[0]!.map((row) => row.layout)).toContain(sharedKey);
		expect(page.state.sessions.map((row) => row.layout)).toContain(sharedKey);
	});

	it("republish with empty stats: no session or progress record, the settings record carries the shared ids", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		store.state.layoutRkeys = { "shared:abc123+shared:abc123": "abc123" };
		const page = fakeHost({ geometry: "shared:abc123", keymap: "shared:abc123", targetCpm: 300, keyboardOrder: true, realWords: false });
		page.rows["shared:abc123+shared:abc123"] = { geometry: "shared:abc123", keymap: "shared:abc123", targetCpm: 300, keyboardOrder: true, realWords: false };
		page.state.stats = {};
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		expect(puts.filter((p) => p.collection === SESSION)).toEqual([]);
		expect(puts.filter((p) => p.collection === PROGRESS)).toEqual([]);
		const settingsPut = puts.find((p) => p.collection === SETTINGS);
		expect(settingsPut).toBeDefined();
		expect(settingsPut!.record).toMatchObject({ geometry: "shared:abc123", keymap: "shared:abc123", targetCpm: 300, keyboardOrder: true, realWords: false });
	});

	it("outbox rows are rewritten from the local pairing to the shared one", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		store.state.outbox = [{ layout: "go60+qwerty", chars: 2, errors: 0, ms: 500, stats: { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } } }];
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		const sharedKey = `shared:${rkey}+shared:${rkey}`;
		const sessionPut = puts.find((p) => p.collection === SESSION);
		expect(sessionPut).toBeDefined();
		expect(sessionPut!.record.layout).toBe(sharedKey);
	});

	it("the carry purges the orphan's progressRkeys and progressSeen from the saved sync state, and keeps its layout rkey", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		store.state.layoutRkeys = { "go60+qwerty": "phantom1", "go60+colemak": "keep1" };
		store.state.progressRkeys = { "go60+qwerty": "pr1", "go60+colemak": "pr2" };
		store.state.progressSeen = { "go60+qwerty": { a: { ttMs16: 1, bestMs16: 1, samples: 1, errors: 0 } }, "go60+colemak": { a: { ttMs16: 2, bestMs16: 2, samples: 2, errors: 0 } } };
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		expect(store.state.layoutRkeys["go60+qwerty"]).toBe("phantom1");
		expect("go60+qwerty" in store.state.progressRkeys).toBe(false);
		expect("go60+qwerty" in store.state.progressSeen!).toBe(false);
		// The rest of the row survives untouched.
		expect(store.state.layoutRkeys["go60+colemak"]).toBe("keep1");
		expect(store.state.progressRkeys["go60+colemak"]).toBe("pr2");
		expect(store.state.progressSeen!["go60+colemak"]).toBeDefined();
		expect(puts.find((p) => p.collection === LAYOUT)).toBeDefined();
	});

	it("a PDS settings record newer than this device's last sync: the carried settings still reach the PDS", async () => {
		const stamp = at(); // a record written around this publish — newer than anything the device ever saw
		const { session, puts } = fakePds({
			[SETTINGS]: [{ uri: `${DID}/${SETTINGS}/self`, value: { $type: SETTINGS, geometry: "corne", keymap: "workman", targetCpm: 150, keyboardOrder: false, realWords: false, updatedAt: stamp } }],
		});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		const sharedId = `shared:${rkey}`;
		const settingsPuts = puts.filter((p) => p.collection === SETTINGS);
		expect(settingsPuts).toHaveLength(1);
		expect(settingsPuts[0]!.record).toMatchObject({ geometry: sharedId, keymap: sharedId, targetCpm: 240, keyboardOrder: true, realWords: false });
	});

	it("publishing the same local pairing twice rewrites one layout record and merges into the shared row", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const first = puts.filter((p) => p.collection === LAYOUT);
		const sharedKey = carryCalls.at(-1)!.targetKey;
		// Back on the local pairing with fresh typing, while the shared row holds what the first publish carried.
		storedStats.set(sharedKey, { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } });
		page.state.geometryId = "go60";
		page.state.keymapId = "qwerty";
		page.state.stats = { a: { ttMs16: 2800, bestMs16: 2400, samples: 5, errors: 0 }, b: { ttMs16: 4000, bestMs16: 3900, samples: 2, errors: 0 } };
		await account.publish(g, keymap, keys);
		storedStats.clear();
		const layouts = puts.filter((p) => p.collection === LAYOUT);
		expect(layouts).toHaveLength(first.length + 1);
		expect(new Set(layouts.map((p) => p.rkey)).size).toBe(1);
		expect(carryCalls.at(-1)!.targetKey).toBe(sharedKey);
		expect(carryCalls.at(-1)!.mergedStats.a.samples).toBe(13);
		expect(carryCalls.at(-1)!.mergedStats.b.samples).toBe(2);
	});

	it("carried numbers reach the repo as a progress record even when no session was open", async () => {
		const { session, puts } = fakePds({});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		carryStore.state = store.state;
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const sharedKey = carryCalls.at(-1)!.targetKey;
		const progress = puts.filter((p) => p.collection === PROGRESS);
		expect(progress.at(-1)?.record.layout).toBe(sharedKey);
		expect(store.state.progressRkeys[sharedKey]).toBe(progress.at(-1)!.rkey);
		expect(puts.filter((p) => p.collection === SESSION)).toHaveLength(0);
	});

	it("the trailing sync drops the orphan pairing's stale session rows, keeps the shared pairing's records", async () => {
		const { session, puts } = fakePds({
			[SESSION]: [{ uri: `at://${DID}/${SESSION}/stale0000001`, value: { $type: SESSION, layout: "go60+qwerty", chars: 100, errors: 3, ms: 4200, stats: [] } }],
		});
		const store = memStore();
		const page = fakeHost({ geometry: "go60", keymap: "qwerty", targetCpm: 240, keyboardOrder: true, realWords: false });
		page.state.stats = { a: { ttMs16: 3000, bestMs16: 2500, samples: 8, errors: 1 } };
		const account = new Account(page.host, new Sync(session, store));
		page.attach(account);
		// app-main's wiring: the open session closes, and its record goes out under the layout on screen.
		page.host.endSession = async () => {
			await account.pushSession({ chars: 120, errors: 3, ms: 9000, stats: page.state.stats });
		};
		carryStore.state = store.state;
		// A plain boot-shaped sync first: the orphan's stale session row loads into the page and the history
		// cache, exactly what a plain boot must keep doing.
		await account.syncNow(false);
		expect(page.sessionsWrites).toHaveLength(1);
		expect(page.sessionsWrites[0]!.map((row) => row.layout)).toContain("go60+qwerty");
		expect(savedHistory).toHaveLength(1);
		expect(savedHistory[0]!.map((row) => row.layout)).toContain("go60+qwerty"); // the seed lands, so the removal below is the exclusion's doing
		const { g, keymap, keys } = publishResolved();
		await account.publish(g, keymap, keys);
		const rkey = puts.find((p) => p.collection === LAYOUT)!.rkey;
		const sharedKey = `shared:${rkey}+shared:${rkey}`;
		// The trailing sync — the second write of h.writeSessions — keeps none of the orphan's rows.
		expect(page.sessionsWrites).toHaveLength(2);
		expect(page.sessionsWrites[1]!.map((row) => row.layout)).not.toContain("go60+qwerty");
		expect(page.state.sessions.map((row) => row.layout)).not.toContain("go60+qwerty");
		// And the history cache the trailing sync wrote down agrees.
		expect(savedHistory).toHaveLength(2);
		expect(savedHistory[1]!.map((row) => row.layout)).not.toContain("go60+qwerty");
		// Positive half: the live session the close pushed under the shared pairing still lands in the
		// history cache and on the page — the exclusion must not reach the shared pairing's own records.
		expect(page.sessionsWrites[1]!.map((row) => row.layout)).toContain(sharedKey);
		expect(savedHistory[1]!.map((row) => row.layout)).toContain(sharedKey);
		// The shared pairing's records still land: the live session the close pushed, under the shared pairing,
		// and the settings record the trailing sync pushes with the shared ids and carried values.
		const sessionPut = puts.find((p) => p.collection === SESSION && p.record.layout === sharedKey);
		expect(sessionPut).toBeDefined();
		const settingsPuts = puts.filter((p) => p.collection === SETTINGS);
		expect(settingsPuts.at(-1)!.record).toMatchObject({ geometry: `shared:${rkey}`, keymap: `shared:${rkey}`, targetCpm: 240, keyboardOrder: true, realWords: false });
	});
});
