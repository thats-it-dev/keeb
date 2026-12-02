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
	// A pairing does not own its halves: an imported file, or a shared one another pairing still uses, stays.
	const file = (deleted: boolean) => (deleted ? "present — deleted" : "kept");
	return html`
		<tk-sheet size="sm" heading="Delete pairing" .open=${s !== undefined} @tk-close=${p.onCancel}>
			${s ? html`<div class="panel">
				<h3 class="group">Delete ${s.label}</h3>
				${s.blocked ? html`<p class="full warn">This pairing cannot be deleted: ${s.blocked}.</p>` : nothing}
				<div class="full sheet-sec">
					<span class="label">local</span>
					<ul class="sheet-lines">
						<li>stats row: <b>${present(s.localStatsRow)}</b></li>
						<li>settings row: <b>${present(s.localSettingsRow)}</b></li>
						<li>history rows: <b>${s.localHistoryRows}</b> — deleted</li>
						<li>board file: <b>${file(s.localBoardFile)}</b></li>
						<li>map file: <b>${file(s.localMapFile)}</b></li>
					</ul>
				</div>
				<div class="full sheet-sec">
					<span class="label">PDS</span>
					<ul class="sheet-lines">
						<li>layout record: ${s.pdsLayoutRkeys.length ? html`<b>${s.pdsLayoutRkeys.join(", ")}</b>` : "kept — none this pairing alone uses"}</li>
						<li>progress record: ${s.pdsProgressRkey ? html`<b>${s.pdsProgressRkey}</b>` : "none on the PDS"}</li>
						<li>session records: <b>${s.pdsSessionRkeys.length}</b>${s.pdsSessionRkeys.length ? html` — ${s.pdsSessionRkeys.join(", ")}` : ""}</li>
					</ul>
				</div>
				<div class="full row-end">
					<button class="btn ghost" @click=${p.onCancel}>Cancel</button>
					<button class="btn danger" ?disabled=${s.blocked !== undefined} @click=${p.onConfirm}>${iconTrash}<span>Delete</span></button>
				</div>
			</div>` : nothing}
		</tk-sheet>
	`;
}
