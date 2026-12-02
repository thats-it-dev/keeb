import { html, nothing } from "https://kit.thatsit.app/lit.js";
import { signedInAccountControls } from "./account-group.ts";
import { iconTrash } from "./icons.ts";
import type { OrphanRef } from "../app/repair.ts";
import type { Geometry, Keymap } from "../keyboard/types.ts";
import type { PairingsReportRow } from "../app/pairings.ts";
import { layoutKey } from "../data/store.ts";

export type SettingsProps = {
	/** The boards on screen: shipped and imported ones together, since either can be picked. */
	geometries: Geometry[];
	keymaps: Keymap[];
	geometryId: string;
	keymapId: string;
	/** The goal as the learner types it, in words per minute; storage keeps characters. */
	goalWpm: number;
	/** Minutes of practice today's bar aims for; 0 turns the bar off. Local to this device. */
	dailyGoalMin: number;
	/** Teach in keyboard order rather than by how often the language uses each letter. */
	keyboardOrder: boolean;
	/** Take words from the corpus instead of inventing them from the letter model. */
	realWords: boolean;
	did: string;
	handle: string;
	boards: Geometry[];
	maps: Keymap[];
	/** Whether the sheet is open; the element owns the modal lifecycle off this one flag. */
	open: boolean;
	onClose: (open: boolean) => void;
	onPick: (part: "g" | "k", value: string) => void;
	onGoal: (e: Event) => void;
	onDailyGoal: (e: Event) => void;
	/** A curriculum switch, flipped: the handler reads the current state, not the props this render closed
	 *  over, so two clicks inside one frame cannot send the same flipped value twice. */
	onCurriculum: (part: "keyboardOrder" | "realWords") => void;
	onUpload: (e: Event) => void;
	onHandle: (value: string) => void;
	onSignIn: () => void;
	onSignOut: () => void;
	onSync: () => void;
	onPublish: () => void;
	/** Copy a JSON snapshot of this browser's local storage to the clipboard. Offline-safe. */
	onCopyDiagnostics: () => void;
	onRemoveBoard: (id: string) => void;
	onRemoveMap: (id: string) => void;
	/** Stats rows whose layout was deleted. Each is offered a target board+keymap pair the numbers can be
	 *  folded into. */
	orphans: OrphanRef[];
	/** The target the learner picked per orphan (the current selection as the default). */
	orphanTargets: Record<string, { g: string; k: string }>;
	onPickOrphanTarget: (orphanKey: string, part: "g" | "k", value: string) => void;
	/** True while any fold is in flight; every row's button is disabled meanwhile. */
	busy: boolean;
	/** Fold the orphan into the target the learner picked. Re-renders the lists afterwards. */
	onRemapOrphan: (orphanKey: string) => void;
	/** The pairings report, computed when the dialog opens — undefined until the first refresh lands. */
	pairings?: PairingsReportRow[];
	/** True while the report is being refreshed; the section shows a loading line meanwhile. */
	pairingsLoading: boolean;
	/** Ask the page to open the confirm sheet for one pairing. */
	onRequestDelete: (key: string) => void;
};

/**
 * The settings sheet: five named groups inside one scrollable sheet. The kit opens and closes it off the
 * `.open` binding and fires `tk-close` for Escape and the backdrop.
 */
export function settingsDialog(p: SettingsProps) {
	const fileRow = (b: { id: string; name: string }, label: string, onRemove: (id: string) => void) =>
		html`<div class="row"><div class="text"><span>${b.name}</span><small>${label}</small></div><div class="actions"><button class="icon-btn" aria-label=${`Remove ${b.name}`} @click=${() => onRemove(b.id)}>${iconTrash}</button></div></div>`;
	return html`
		<tk-sheet size="lg" heading="Settings" .open=${p.open} @tk-close=${() => p.onClose(false)}>
			<div class="form">
				<h3 class="group">keyboard</h3>
				<label for="set-kb">keyboard</label><select id="set-kb" @change=${(e: Event) => p.onPick("g", (e.target as HTMLSelectElement).value)}>
					${p.geometries.map((g) => html`<option value=${g.id} ?selected=${g.id === p.geometryId}>${g.name}</option>`)}
				</select>
				<label for="set-map">keymap</label><select id="set-map" @change=${(e: Event) => p.onPick("k", (e.target as HTMLSelectElement).value)}>
					${p.keymaps.map((k) => html`<option value=${k.id} ?selected=${k.id === p.keymapId}>${k.name}</option>`)}
				</select>
				<label for="set-goal">goal wpm</label><input id="set-goal" type="number" min="15" max="120" step="5" .value=${String(p.goalWpm)} @change=${p.onGoal} />
				<h3 class="group">practice</h3>
				<label for="set-daily">daily goal (min)</label><input id="set-daily" type="number" min="0" max="240" step="5" .value=${String(p.dailyGoalMin)} @change=${p.onDailyGoal} />
				<!-- The curriculum switches, in words a learner has, on kit switches (sharedStyles carries
				     .switch): label left, control right, applied on the click. Both change what the next line
				     contains, so neither belongs in a place you discover by accident. -->
				<label id="tt-kb-order">teach in keyboard order</label><button class="switch" role="switch" aria-checked=${String(p.keyboardOrder)} aria-labelledby="tt-kb-order" @click=${() => p.onCurriculum("keyboardOrder")}></button>
				<label id="tt-real-words">use real words</label><button class="switch" role="switch" aria-checked=${String(p.realWords)} aria-labelledby="tt-real-words" @click=${() => p.onCurriculum("realWords")}></button>
				<h3 class="group">account</h3>
				${p.did
					? html`<div class="full sync">
						<span class="label">${p.did}</span>
						${signedInAccountControls(p).map((c) => html`<button class="btn ghost" @click=${c.onClick}>${c.label}</button>`)}
					</div>`
					: html`<label for="set-handle">atproto handle</label>
					<input id="set-handle" aria-label="atproto handle" placeholder="you.bsky.social" .value=${p.handle} @input=${(e: Event) => p.onHandle((e.target as HTMLInputElement).value)} />
					<div class="full"><button class="btn" @click=${p.onSignIn}>Sign in</button></div>`}
				<div class="full"><button class="btn ghost" @click=${p.onCopyDiagnostics}>Copy diagnostics</button></div>
				<h3 class="group">layout files</h3>
				<label for="set-upload">layout file</label><input id="set-upload" type="file" accept=".json,application/json" @change=${p.onUpload} />
				${p.boards.length ? html`<div class="full rows">${p.boards.map((b) => fileRow(b, `${b.keys.length} keys`, p.onRemoveBoard))}</div>` : nothing}
				${p.maps.length ? html`<div class="full rows">${p.maps.map((m) => fileRow(m, "characters", p.onRemoveMap))}</div>` : nothing}
				<h3 class="group">layout pairings</h3>
				${p.pairingsLoading ? html`<p class="full empty">loading pairings…</p>` : nothing}
				${!p.pairingsLoading && (!p.pairings || p.pairings.length === 0) ? html`<p class="full empty">no layout pairings recorded yet</p>` : nothing}
				${!p.pairingsLoading && p.pairings && p.pairings.length ? html`<div class="full pairings">${pairingsRows(p)}</div>` : nothing}
				${p.orphans.length ? html`<div class="full">
					<div class="label">orphaned progress — fold into a surviving layout</div>
					${p.orphans.map((o) => {
						const target = p.orphanTargets[o.key] ?? { g: p.geometryId, k: p.keymapId };
						return html`<div class="row">
							<span class="label">${o.key}</span>
							<select aria-label=${`Remap ${o.key} — board`} .value=${target.g} @change=${(e: Event) => p.onPickOrphanTarget(o.key, "g", (e.target as HTMLSelectElement).value)}>
								${p.geometries.map((g) => html`<option value=${g.id}>${g.name}</option>`)}
							</select>
							<select aria-label=${`Remap ${o.key} — keymap`} .value=${target.k} @change=${(e: Event) => p.onPickOrphanTarget(o.key, "k", (e.target as HTMLSelectElement).value)}>
								${p.keymaps.map((k) => html`<option value=${k.id}>${k.name}</option>`)}
							</select>
							<button class="btn" ?disabled=${p.busy} @click=${() => p.onRemapOrphan(o.key)}>Remap</button>
						</div>`;
					})}
				</div>` : nothing}
			</div>
		</tk-sheet>
	`;
}

/** One pairings row per report row: a ghost Delete for anything the rules allow, a "most used" badge on the winner. */
function pairingsRows(p: SettingsProps) {
	const activeKey = layoutKey(p.geometryId, p.keymapId);
	const mostUsedKey = p.pairings?.find((r) => r.isMostUsed)?.key;
	return (p.pairings ?? []).map((row) => {
		const canDelete = row.key !== activeKey && row.key !== mostUsedKey;
		return html`<div class="pairing">
			<div class="pairing-head">
				<span class="pairing-label">${row.label}</span>
				${row.isMostUsed ? html`<span class="badge">most used</span>` : nothing}
				${canDelete ? html`<button class="btn ghost" aria-label=${`Delete ${row.label}`} @click=${() => p.onRequestDelete(row.key)}>Delete</button>` : nothing}
			</div>
			<span class="label">local ${row.localSamples} samples · PDS ${row.pdsProgressSamples} samples · ${row.pdsSessions} sessions · ${row.pdsChars} chars</span>
		</div>`;
	});
}
