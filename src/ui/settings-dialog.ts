import { html, nothing } from "https://kit.thatsit.app/lit.js";
import { signedInAccountControls } from "./account-group.ts";
import { iconTrash, iconX } from "./icons.ts";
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
	syncNote: string;
	boards: Geometry[];
	maps: Keymap[];
	problems: string[];
	onClose: (open: boolean) => void;
	onClick: (e: MouseEvent) => void;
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
	error: string | undefined;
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
 * The settings modal: four named groups inside a dialog that scrolls its own content.
 *
 * Clicks on the ::backdrop land on the dialog element itself, not on its children, which is how the
 * dialog closes on a click outside — the caller owns that test, since it needs the element.
 */
export function settingsDialog(p: SettingsProps) {
	const boardRow = (b: { id: string; name: string }, label: string, onRemove: (id: string) => void) =>
		html`<div class="board"><span>${b.name}</span> <span class="label">${label}</span> <button class="x" aria-label=${`Remove ${b.name}`} @click=${() => onRemove(b.id)}>${iconTrash}</button></div>`;
	return html`
		<dialog @close=${() => p.onClose(false)} @click=${p.onClick} aria-label="Settings">
			<div class="modal-head">
				<span class="label">settings</span>
				<button class="x" aria-label="Close settings" @click=${() => p.onClose(false)}>${iconX}</button>
			</div>
			<div class="panel">
				<h3 class="group">keyboard</h3>
				<label><span class="label">keyboard</span><select @change=${(e: Event) => p.onPick("g", (e.target as HTMLSelectElement).value)}>
						${p.geometries.map((g) => html`<option value=${g.id} ?selected=${g.id === p.geometryId}>${g.name}</option>`)}
					</select></label>
				<label><span class="label">keymap</span><select @change=${(e: Event) => p.onPick("k", (e.target as HTMLSelectElement).value)}>
						${p.keymaps.map((k) => html`<option value=${k.id} ?selected=${k.id === p.keymapId}>${k.name}</option>`)}
					</select></label>
				<label><span class="label">goal wpm</span><input type="number" min="15" max="120" step="5" .value=${String(p.goalWpm)} @change=${p.onGoal} /></label>
				<h3 class="group">practice</h3>
				<label><span class="label">daily goal (min)</span><input type="number" min="0" max="240" step="5" .value=${String(p.dailyGoalMin)} @change=${p.onDailyGoal} /></label>
				<!-- The curriculum switches, in words a learner has, on kit switches (sharedStyles carries
				     .switch): label left, control right, applied on the click. Both change what the next line
				     contains, so neither belongs in a place you discover by accident. -->
				<label class="full row"><span class="label" id="tt-kb-order">teach in keyboard order</span><button class="switch" role="switch" aria-checked=${String(p.keyboardOrder)} aria-labelledby="tt-kb-order" @click=${() => p.onCurriculum("keyboardOrder")}></button></label>
				<label class="full row"><span class="label" id="tt-real-words">use real words</span><button class="switch" role="switch" aria-checked=${String(p.realWords)} aria-labelledby="tt-real-words" @click=${() => p.onCurriculum("realWords")}></button></label>
				<h3 class="group">account</h3>
				<div class="full sync">
					${p.did
						? html`<span class="label">${p.did}</span>
								${signedInAccountControls(p).map((c) => html`<button class="btn ghost" @click=${c.onClick}>${c.label}</button>`)}`
						: html`<input
									aria-label="atproto handle"
									placeholder="you.bsky.social"
									.value=${p.handle}
									@input=${(e: Event) => p.onHandle((e.target as HTMLInputElement).value)}
								/>
								<button class="btn" @click=${p.onSignIn}>Sign in</button>`}
				</div>
				<div class="full"><button class="btn ghost" @click=${p.onCopyDiagnostics}>Copy diagnostics</button></div>
				${p.syncNote ? html`<p class="full warn">${p.syncNote}</p>` : nothing}
				<h3 class="group">layout files</h3>
				<label><span class="label">layout file</span><input type="file" accept=".json,application/json" @change=${p.onUpload} /></label>
				${p.boards.length ? html`<div class="full">${p.boards.map((b) => boardRow(b, `${b.keys.length} keys`, p.onRemoveBoard))}</div>` : nothing}
				${p.maps.length ? html`<div class="full">${p.maps.map((m) => boardRow(m, "characters", p.onRemoveMap))}</div>` : nothing}
				${p.error ? html`<p class="full warn">${p.error}</p>` : nothing}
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
				${p.problems.length ? html`<ul class="full problems">${p.problems.map((x) => html`<li>${x}</li>`)}</ul>` : nothing}
			</div>
		</dialog>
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
			<span class="label">local ${row.localSamples} samples · PDS ${row.pdsProgressSamples} samples · ${row.localSessions + row.pdsSessions} sessions · ${row.localChars + row.pdsChars} chars</span>
		</div>`;
	});
}

// showModal() and close() are imperative, so the reactive flag on the page drives them once per update.
export function syncDialog(root: DocumentFragment | HTMLElement, open: boolean): void {
	const dlg = root.querySelector("dialog") as HTMLDialogElement | null;
	if (!dlg || dlg.open === open) return;
	if (open) dlg.showModal();
	else dlg.close();
}
