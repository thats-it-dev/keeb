import { html, nothing } from "https://kit.thatsit.app/lit.js";
import { iconTrash } from "./icons.ts";
import type { PairingDeleteSummary } from "../app/pairings.ts";

export type DeletePairingDialogProps = {
	/** The summary, computed when the sheet opens — never derived mid-render. `undefined` renders nothing. */
	summary: PairingDeleteSummary | undefined;
	onConfirm: () => void;
	onCancel: () => void;
};

/**
 * The per-pairing confirm sheet: a pure render + open/close sync. Every deletion decision lives in the
 * page; this only says what the summary says. The kit opens and closes the sheet itself off the
 * `.open` binding, and fires `tk-close` for Escape and the backdrop.
 */
export function deletePairingDialog(p: DeletePairingDialogProps) {
	const s = p.summary;
	const present = (b: boolean) => (b ? "present — deleted" : "none");
	const keptOrDeleted = (fileHeld: boolean) =>
		s ? (s.isShared ? (fileHeld ? "present — deleted" : "not held locally") : "kept — imported layouts are never deleted") : "";
	return html`
		<tk-sheet heading="Delete pairing" .open=${s !== undefined} @tk-close=${p.onCancel}>
			${s ? html`<div class="panel">
				<h3 class="group">Delete ${s.label}</h3>
				${s.blocked ? html`<p class="full warn">This pairing cannot be deleted: ${s.blocked}.</p>` : nothing}
				<div class="full sheet-sec">
					<span class="label">local</span>
					<ul class="sheet-lines">
						<li>stats row: <b>${present(s.localStatsRow)}</b></li>
						<li>settings row: <b>${present(s.localSettingsRow)}</b></li>
						<li>history rows: <b>${s.localHistoryRows}</b> — deleted</li>
						<li>board file: <b>${keptOrDeleted(s.localBoardFile)}</b></li>
						<li>map file: <b>${keptOrDeleted(s.localMapFile)}</b></li>
					</ul>
				</div>
				<div class="full sheet-sec">
					<span class="label">PDS</span>
					<ul class="sheet-lines">
						<li>layout record: ${s.isShared ? (s.pdsLayoutRkey ? html`<b>${s.pdsLayoutRkey}</b>` : "none on the PDS") : "never — not a shared layout"}</li>
						<li>progress record: ${s.pdsProgressRkey ? html`<b>${s.pdsProgressRkey}</b>` : "none on the PDS"}</li>
						<li>session records: <b>${s.pdsSessionRkeys.length}</b>${s.pdsSessionRkeys.length ? html` — ${s.pdsSessionRkeys.join(", ")}` : ""}</li>
					</ul>
				</div>
				<div class="full row sheet-actions">
					<button class="btn" ?disabled=${s.blocked !== undefined} @click=${p.onConfirm}>${iconTrash}<span>Delete</span></button>
					<button class="btn ghost" @click=${p.onCancel}>Cancel</button>
				</div>
			</div>` : nothing}
		</tk-sheet>
	`;
}
