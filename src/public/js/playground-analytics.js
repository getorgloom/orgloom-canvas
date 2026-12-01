/* Public demo interaction tracking: fixed action names, never record/field values. */
(function () {
	'use strict';
	if (!window.ORGLOOM_MOCK || navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) {
		return;
	}
	const actions = [
		['[data-ccm-action="spawn"]', 'add_record_here'],
		['[data-pending-pick-load]', 'import_record'],
		['[data-pick-id]', 'pick_record'],
		['[data-related-pick]', 'find_related'],
		['[data-rel-object]', 'load_related'],
		['[data-bulk-add-menu]', 'add_records_menu'],
		['[data-bulk-ops]', 'tools_menu'],
		['[data-bulk-share]', 'share_canvas'],
		['[data-bulk-save-primary]', 'save_canvas'],
		['[data-bulk-save]', 'save_export_menu'],
		['[data-bulk-upload]', 'upload_review'],
		['[data-playground-reset]', 'reset_demo'],
		['[data-add-menu="browse"], [data-bec-action="browse"]', 'browse_records'],
		['[data-add-menu="blank"], [data-bec-action="blank"], [data-pending-pick-blank]', 'create_record'],
		['[data-add-menu="request"], [data-bec-action="request"]', 'request_record'],
		['[data-add-menu="csv"], [data-bec-action="csv"]', 'import_csv'],
		['[data-add-menu="soql"], [data-bec-action="soql"]', 'import_soql'],
		['.rb-load-btn', 'load_records'],
		['[data-rb-row-checkbox], [data-rb-select-page]', 'select_records'],
		['[data-rb-add-filter]', 'add_browse_filter'],
		['#soql-preview-btn', 'preview_query'],
		['#soql-commit-btn', 'load_query_results'],
		['[data-editor-element="modal-submit"]', 'save_record_draft'],
		['#upload-confirm', 'confirm_upload'],
		['#upload-cancel', 'cancel_upload'],
		['[data-bulk-op="migrate-org"]', 'migrate_records'],
		['[data-bulk-op="bulk-edit"]', 'bulk_edit'],
		['[data-bulk-op="auto-fill"]', 'auto_fill'],
		['[data-bulk-op="script"]', 'run_script'],
		['[data-bulk-op="refresh-sf"]', 'refresh_records'],
		['[data-bulk-op="mark-delete"]', 'mark_records_for_deletion'],
		['[data-bulk-op="diff"]', 'review_changes'],
		['[data-bulk-op="search"]', 'search_canvas'],
		['[data-bulk-op="find-dupes"]', 'find_duplicates'],
		['[data-bulk-op="generate-ai"]', 'generate_records'],
		['[data-pg-convert-cancel]', 'continue_in_demo'],
		// Keep the historical action name for continuity in existing dashboards.
		['[data-pg-convert-go], [data-pg-ai-go], [data-pg-migration-go], .app-playground-signup-cta', 'join_beta'],
		['.app-playground-brand', 'back_to_home'],
	];
	document.addEventListener(
		'click',
		function (event) {
			// The demo bridge re-dispatches clicks after its prompts; count the real click once.
			if (!event.isTrusted || !event.target || typeof event.target.closest !== 'function') {
				return;
			}
			const match = actions.find(([selector]) => event.target.closest(selector));
			if (!match) {
				return;
			}
			try {
				window.posthog?.capture('playground_action_clicked', { action: match[1], page_path: '/playground' });
				// A populated canvas can now be the tour's work, so count actual visitor actions.
				const meaningful = [
					'add_record_here',
					'import_record',
					'create_record',
					'pick_record',
					'load_records',
					'load_related',
					'load_query_results',
					'save_record_draft',
					'confirm_upload',
				];
				if (
					meaningful.includes(match[1]) &&
					!window.sessionStorage.getItem('orgloom.playground.firstActionFired')
				) {
					window.sessionStorage.setItem('orgloom.playground.firstActionFired', '1');
					window.posthog?.capture('playground_first_action', { action: match[1] });
				}
			} catch (_) {
				// Analytics must never interrupt the demo.
			}
		},
		true,
	);
})();
