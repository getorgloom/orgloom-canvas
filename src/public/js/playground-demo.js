/* Guided playback operates the public mock UI; it never connects to a Salesforce org. */
(function () {
	'use strict';
	if (!window.ORGLOOM_MOCK || !window.OrgLoomMock) {
		return;
	}
	const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	const playbackRate = 1.25;
	let active = false;
	let paused = false;
	let generation = 0;
	let chapter = -1;
	let interrupted = false;
	let highlightTarget = null;
	let cursorFollowsTarget = true;
	let cancelConnectionDrag = null;
	let frame = 0;
	const stopped = new Error('Demo stopped');
	const app = () => window.OrgLoom.playgroundDemoApp;
	const records = () => window.__orgloom?.bulkRecords || [];
	const realRecords = () => records().filter((record) => !record.isPending && !record.isTypeNode);
	const card = (record) => record && document.querySelector('[data-rec-id="' + record.id + '"]');
	const findRecord = (objectName) => realRecords().find((record) => record.objectName === objectName);
	const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const visible = (element) =>
		element &&
		element.isConnected &&
		element.getClientRects().length &&
		getComputedStyle(element).visibility !== 'hidden';
	const desktop = () => window.innerWidth >= 900 && window.innerHeight >= 650;
	function capture(name, properties = {}) {
		if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) {
			return;
		}
		try {
			window.posthog?.capture(name, { ...properties, demo_version: 1, page_path: '/playground' });
		} catch (_) {}
	}

	const panel = document.createElement('section');
	panel.className = 'pg-demo-panel';
	panel.setAttribute('aria-label', 'Guided playground demo');
	panel.hidden = true;
	// Fixed product copy only; record values never become markup.
	panel.innerHTML =
		'<div><div class="pg-demo-eyebrow"><span>Org Loom / Guided demo</span><span class="pg-demo-step"></span></div>' +
		'<div aria-live="polite" aria-atomic="true"><h2></h2></div><div class="pg-demo-progress" aria-hidden="true"></div></div>' +
		'<div class="pg-demo-controls"><button type="button" class="pg-demo-primary" data-demo-takeover>Try it yourself</button></div>';
	const launcher = document.createElement('button');
	launcher.type = 'button';
	launcher.className = 'pg-demo-launch';
	launcher.textContent = '▶ Watch guided demo';
	launcher.hidden = true;
	const highlight = document.createElement('div');
	highlight.className = 'pg-demo-highlight';
	highlight.setAttribute('aria-hidden', 'true');
	highlight.hidden = true;
	const pointer = document.createElement('div');
	pointer.className = 'pg-demo-pointer';
	pointer.style.setProperty('--pg-demo-cursor-duration', 700 / playbackRate + 'ms');
	pointer.setAttribute('aria-hidden', 'true');
	pointer.hidden = true;
	pointer.innerHTML =
		'<svg viewBox="0 0 25 31" fill="currentColor" stroke="#181b20" stroke-width="1.5"><path d="M2 1v25l7-6 5 10 5-3-5-10 9-1Z"/></svg>';
	document.body.append(panel, launcher, highlight, pointer);
	const title = panel.querySelector('h2');
	const stepLabel = panel.querySelector('.pg-demo-step');
	const takeoverButton = panel.querySelector('[data-demo-takeover]');
	const progress = panel.querySelector('.pg-demo-progress');
	new ResizeObserver(() => {
		if (!panel.hidden) {
			document.body.style.setProperty('--pg-demo-height', panel.offsetHeight + 32 + 'px');
		}
	}).observe(panel);

	window.OrgLoom.playgroundDemo = {
		get active() {
			return active;
		},
		get paused() {
			return paused;
		},
	};
	function showPanel(heading) {
		title.textContent = heading;
		panel.hidden = false;
		launcher.hidden = true;
		document.body.classList.add('pg-demo-active');
		window.dispatchEvent(new Event('resize'));
	}
	function focusTarget(element, cursor = true) {
		highlightTarget = element;
		cursorFollowsTarget = cursor;
		if (!visible(element)) {
			highlight.hidden = true;
			return;
		}
		const rect = element.getBoundingClientRect();
		Object.assign(highlight.style, {
			left: rect.left - 4 + 'px',
			top: rect.top - 4 + 'px',
			width: rect.width + 8 + 'px',
			height: rect.height + 8 + 'px',
		});
		highlight.hidden = false;
		if (cursor) {
			pointer.hidden = false;
			const cursorLeft = rect.left + rect.width * 0.7;
			const cursorTop = rect.top + rect.height * 0.6;
			Object.assign(pointer.style, {
				left: cursorLeft + 'px',
				top: cursorTop + 'px',
			});
			// Reveal the stationary outline only once the animated cursor arrives.
			// Checking its rendered position also handles scrolling and reduced motion.
			const cursorRect = pointer.getBoundingClientRect();
			highlight.hidden = Math.abs(cursorRect.left - cursorLeft) > 1 || Math.abs(cursorRect.top - cursorTop) > 1;
		}
	}
	function trackHighlight() {
		if (!active) {
			return;
		}
		if (highlightTarget) {
			focusTarget(highlightTarget, cursorFollowsTarget);
		}
		frame = requestAnimationFrame(trackHighlight);
	}
	function check(run) {
		if (!active || generation !== run) {
			throw stopped;
		}
	}
	async function gate(run) {
		check(run);
		while (paused || document.hidden) {
			await delay(80);
			check(run);
		}
	}
	async function hold(ms, run) {
		const duration = ms / playbackRate;
		for (let elapsed = 0; elapsed < duration; elapsed += 80) {
			await gate(run);
			await delay(Math.min(80, duration - elapsed));
		}
		await gate(run);
	}
	async function waitFor(get, run) {
		for (let elapsed = 0; elapsed < 12000; elapsed += 80) {
			await gate(run);
			const result = get();
			if (result) {
				return result;
			}
			await delay(80);
		}
		throw new Error('Demo control unavailable');
	}
	async function element(selector, run) {
		return waitFor(() => {
			const el = document.querySelector(selector);
			return visible(el) && !el.disabled && el;
		}, run);
	}
	async function click(selector, run, afterPause = 1000) {
		const el = typeof selector === 'string' ? await element(selector, run) : selector;
		focusTarget(el);
		await hold(1400, run);
		// Re-rendered controls must be resolved again after the visual pause.
		const current = typeof selector === 'string' ? await element(selector, run) : el;
		check(run);
		if (!visible(current)) {
			throw new Error('Demo control moved');
		}
		current.click();
		// The next surface may open over a still-visible button. Clear its outline now.
		focusTarget(null);
		// Let the result of each action settle before pointing at the next control.
		await hold(afterPause, run);
	}
	async function fill(selector, value, run, afterPause = 1400) {
		const el = await element(selector, run);
		focusTarget(el);
		await hold(1000, run);
		el.value = '';
		for (const character of value) {
			await gate(run);
			el.value += character;
			el.dispatchEvent(new Event('input', { bubbles: true }));
			await hold(160, run);
		}
		el.dispatchEvent(new Event('change', { bubbles: true }));
		await hold(afterPause, run);
	}
	async function related(objectName, run) {
		const account = findRecord('Account');
		await click('[data-rec-id="' + account.id + '"] [data-related-pick]', run);
		await click(
			'[data-rel-object="' + objectName + '"][data-rel-direction="child"][data-rel-field="AccountId"]',
			run,
		);
		await waitFor(() => findRecord(objectName), run);
		await hold(1200, run);
		await arrange(run);
	}
	async function arrange(run) {
		const transition = app().arrange();
		if (transition) {
			try {
				focusTarget(null);
				const framing = reducedMotion ? 1 : Math.round(30 / playbackRate);
				for (let frame = 0; frame <= framing; frame++) {
					await gate(run);
					transition.prepare(frame / framing);
					await delay(16);
				}
				for (const [index, id] of transition.recordIds.entries()) {
					await gate(run);
					const target = card(records().find((record) => record.id === id));
					focusTarget(target);
					await hold(850, run);
					pointer.classList.add('is-dragging');
					const frames = reducedMotion ? 1 : Math.round(60 / playbackRate);
					for (let frame = 0; frame <= frames; frame++) {
						await gate(run);
						transition.update(index, frame / frames);
						await new Promise(requestAnimationFrame);
						check(run);
						focusTarget(target);
					}
					pointer.classList.remove('is-dragging');
					if (index < transition.recordIds.length - 1) {
						await hold(200, run);
					}
				}
			} finally {
				pointer.classList.remove('is-dragging');
				// Keep the current positions when paused or interrupted by a visitor.
				transition.finish();
			}
		}
	}
	async function connectRecords(source, destination, run) {
		const sourceRect = card(source).getBoundingClientRect();
		const destinationRect = card(destination).getBoundingClientRect();
		const from = { x: sourceRect.left + sourceRect.width / 2, y: sourceRect.top + 2 };
		const to = { x: destinationRect.left + destinationRect.width / 2, y: destinationRect.bottom - 2 };
		const dispatch = (type, point, buttons) =>
			document.dispatchEvent(
				new MouseEvent(type, {
					bubbles: true,
					cancelable: true,
					clientX: point.x,
					clientY: point.y,
					button: 0,
					buttons,
				}),
			);
		focusTarget(null);
		pointer.hidden = false;
		Object.assign(pointer.style, { left: from.x + 'px', top: from.y + 'px' });
		await hold(850, run);
		dispatch('mousemove', from, 0);
		dispatch('mousedown', from, 1);
		cancelConnectionDrag = () => dispatch('mouseup', { x: -100, y: -100 }, 0);
		pointer.classList.add('is-dragging');
		try {
			const frames = reducedMotion ? 1 : Math.round(75 / playbackRate);
			for (let frame = 0; frame <= frames; frame++) {
				await gate(run);
				const progress = frame / frames;
				const eased = progress * progress * (3 - 2 * progress);
				const point = { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
				Object.assign(pointer.style, { left: point.x + 'px', top: point.y + 'px' });
				dispatch('mousemove', point, 1);
				await new Promise(requestAnimationFrame);
			}
			await gate(run);
			dispatch('mouseup', to, 0);
			cancelConnectionDrag = null;
		} finally {
			cancelConnectionDrag?.();
			cancelConnectionDrag = null;
			pointer.classList.remove('is-dragging');
		}
		await waitFor(() => source.values?.AccountId === destination.loadedFromId, run);
		focusTarget(card(source), false);
	}
	async function addHere(run, horizontal = 0.43, vertical = 0.35) {
		const canvas = await element('#bulk-canvas-cy', run);
		const rect = canvas.getBoundingClientRect();
		const x = rect.left + rect.width * horizontal;
		const y = rect.top + rect.height * vertical;
		focusTarget(null);
		pointer.hidden = false;
		Object.assign(pointer.style, { left: x + 'px', top: y + 'px' });
		await hold(700, run);
		canvas.dispatchEvent(
			new MouseEvent('contextmenu', {
				bubbles: true,
				cancelable: true,
				clientX: x,
				clientY: y,
				button: 2,
			}),
		);
		await click('[data-ccm-action="spawn"]', run);
	}
	async function editField(name, value, run, afterPause = 1400) {
		const selector = '[data-editor-element="insert-form"] [name="' + name + '"]';
		const field = await waitFor(() => document.querySelector(selector), run);
		const section = field.closest('.field-section.collapsed');
		if (section) {
			await click(section.querySelector('[data-toggle]'), run);
		}
		field.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'instant' : 'smooth' });
		await fill(selector, value, run, afterPause);
	}
	const chapters = [
		{
			id: 'import',
			title: 'Right-click to import a sample record.',
			async play(run) {
				await hold(750, run);
				await addHere(run);
				await click('[data-pending-pick-load]', run);
				await fill('#fop-search', 'Account', run);
				await click('[data-fop-pick="Account"]', run);
				await fill('.ftnp-search', 'Alder Peak', run);
				await click('.ftnp-list [data-pick-id]', run, 0);
				await waitFor(() => findRecord('Account'), run);
				app().fit();
				focusTarget(null);
			},
		},
		{
			id: 'relationships',
			title: 'Find related records, without opening more tabs.',
			async play(run) {
				await related('Contact', run);
				await related('Opportunity', run);
				focusTarget(null);
			},
		},
		{
			id: 'edit',
			title: 'Double-click a record to edit it in place.',
			async play(run) {
				const opportunity = findRecord('Opportunity');
				focusTarget(card(opportunity));
				await hold(750, run);
				await app().openRecord(opportunity.id);
				await editField('Amount', '24000', run, 0);
			},
		},
		{
			id: 'draft',
			title: 'Save a draft. Salesforce stays unchanged until you upload.',
			async play(run) {
				await click('[data-editor-element="modal-submit"]', run);
				await waitFor(() => !document.querySelector('[data-editor-element="insert-form"]'), run);
				focusTarget(null);
			},
		},
		{
			id: 'create',
			title: 'Create a new record and fill in its fields.',
			async play(run) {
				await addHere(run, 0.78, 0.82);
				await click('[data-pending-pick-blank]', run);
				await fill('#fop-search', 'Contact', run);
				await click('[data-fop-pick="Contact"]', run);
				const contact = await waitFor(
					() => realRecords().find((r) => r.objectName === 'Contact' && !r.loadedFromId),
					run,
				);
				focusTarget(card(contact));
				await hold(1400, run);
				await app().openRecord(contact.id);
				await editField('FirstName', 'Jamie', run);
				await editField('LastName', 'Rivera', run);
				await editField('Email', 'jamie@example.com', run, 0);
			},
		},
		{
			id: 'connect',
			title: 'Drag a connection from the draft contact to the account.',
			async play(run) {
				await click('[data-editor-element="modal-submit"]', run);
				await waitFor(() => !document.querySelector('[data-editor-element="insert-form"]'), run);
				await arrange(run);
				const contact = realRecords().find((r) => r.objectName === 'Contact' && !r.loadedFromId);
				await connectRecords(contact, findRecord('Account'), run);
			},
		},
		{
			id: 'review',
			title: 'See a summary of what will be created and updated.',
			async play(run) {
				await click('[data-bulk-upload]', run);
				await element('#upload-confirm', run);
				focusTarget(document.querySelector('#upload-confirm').closest('.modal-body'), false);
			},
		},
		{
			id: 'upload',
			title: 'Try a simulated upload. No real org is connected.',
			async play(run) {
				await click('#upload-confirm', run);
				await waitFor(
					() => document.querySelector('.banner.success')?.textContent.includes('uploaded to Salesforce'),
					run,
				);
				focusTarget(document.querySelector('.banner.success'), false);
				await hold(2500, run);
				await click('#upload-confirm', run); // The successful results view reuses this as Close.
			},
		},
	];
	function stop(reason, keepPanel = false) {
		const wasActive = active;
		active = false;
		paused = false;
		generation++;
		cancelConnectionDrag?.();
		cancelConnectionDrag = null;
		cancelAnimationFrame(frame);
		focusTarget(null);
		pointer.hidden = true;
		if (!keepPanel) {
			panel.hidden = true;
			launcher.hidden = false;
			document.body.classList.remove('pg-demo-active');
			window.dispatchEvent(new Event('resize'));
		}
		if (wasActive) {
			capture('playground_demo_stopped', { reason, step: chapters[chapter]?.id || 'intro' });
		}
	}
	function takeover(reason) {
		const hadFocus = panel.contains(document.activeElement);
		// Keep the work area in place for the visitor's first click/drag/keystroke.
		// Collapsing it on pointerdown would move their intended target before click.
		const handoffInPlace = reason === 'app_interaction' && active;
		stop(reason, handoffInPlace);
		if (handoffInPlace) {
			stepLabel.textContent = 'Your turn';
			showPanel('You’re in control. Keep exploring the sample canvas.');
			takeoverButton.textContent = 'Hide guide';
		}
		if (hadFocus) {
			launcher.focus({ preventScroll: true });
		}
	}
	async function start() {
		if (active) {
			return;
		}
		if (records().length) {
			await app().reset({ watch: true });
			return;
		}
		if (!desktop()) {
			showPanel('Use a desktop or laptop to watch, or explore for yourself.');
			stepLabel.textContent = '';
			progress.replaceChildren();
			return;
		}
		active = true;
		paused = false;
		chapter = -1;
		const run = ++generation;
		takeoverButton.textContent = 'Try it yourself';
		progress.replaceChildren(...chapters.map(() => document.createElement('span')));
		capture('playground_demo_started');
		trackHighlight();
		try {
			for (chapter = 0; chapter < chapters.length; chapter++) {
				await gate(run);
				const step = chapters[chapter];
				panel.dataset.step = step.id;
				showPanel(step.title);
				stepLabel.textContent = '';
				Array.from(progress.children).forEach((dot, index) =>
					dot.classList.toggle('is-done', index <= chapter),
				);
				capture('playground_demo_step_viewed', { step: step.id, step_number: chapter + 1 });
				await hold(
					{ import: 1000, relationships: 0, edit: 0, draft: 0, create: 0, connect: 0, review: 0 }[step.id] ??
						2000,
					run,
				);
				await step.play(run);
				const readingPause =
					{
						import: 300,
						relationships: 0,
						edit: 0,
						draft: 1000,
						create: 0,
						connect: 1250,
						review: 10000,
						upload: 0,
					}[step.id] ?? 6500;
				await hold(readingPause, run);
			}
			check(run);
			stop('completed', true);
			capture('playground_demo_completed');
			panel.dataset.step = 'complete';
			stepLabel.textContent = 'Your turn';
			showPanel('The canvas is yours. Import more records, create drafts, and explore the tools.');
			takeoverButton.textContent = 'Explore this canvas →';
		} catch (error) {
			if (error === stopped || generation !== run) {
				return;
			}
			stop('unavailable', true);
			capture('playground_demo_error', { step: chapters[chapter]?.id || 'intro' });
			showPanel('Walkthrough interrupted. Keep exploring or reset to try again.');
		}
	}
	takeoverButton.addEventListener('click', () => takeover('takeover_button'));
	launcher.addEventListener('click', start);
	// Guide controls must not trigger the app's outside-click dismissal of an open picker.
	window.addEventListener(
		'mousedown',
		(event) => {
			if (panel.contains(event.target)) {
				event.stopPropagation();
			}
		},
		true,
	);
	window.addEventListener(
		'keydown',
		(event) => {
			if (!panel.contains(event.target)) {
				return;
			}
			if (event.key === 'Escape') {
				takeover('escape');
			}
			event.stopPropagation();
		},
		true,
	);
	// Capture before the app: let the very same real interaction take effect after stopping playback.
	for (const type of ['pointerdown', 'keydown', 'click', 'wheel', 'input', 'change']) {
		window.addEventListener(
			type,
			(event) => {
				if (!event.isTrusted || panel.contains(event.target) || launcher.contains(event.target)) {
					return;
				}
				if (type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
					return;
				}
				interrupted = true;
				if (active || (!panel.hidden && event.type === 'keydown' && event.key === 'Escape')) {
					takeover(event.type === 'keydown' && event.key === 'Escape' ? 'escape' : 'app_interaction');
				}
			},
			{ capture: true, passive: true },
		);
	}
	panel.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			takeover('escape');
		}
	});
	window.addEventListener('resize', () => {
		if (active && !desktop()) {
			takeover('small_screen');
		}
	});
	window.addEventListener('pagehide', () => {
		if (active) {
			stop('navigation');
		}
	});
	document.addEventListener('visibilitychange', () => {
		if (active && paused !== document.hidden) {
			paused = document.hidden;
			capture(paused ? 'playground_demo_paused' : 'playground_demo_resumed', {
				reason: paused ? 'tab_hidden' : 'tab_visible',
				step: chapters[chapter]?.id || 'intro',
			});
		}
	});
	(async function boot() {
		for (let elapsed = 0; elapsed < 15000; elapsed += 100) {
			if (app()?.ready() && document.querySelector('[data-bulk-add-menu]')) {
				break;
			}
			await delay(100);
		}
		if (!app()?.ready()) {
			return;
		}
		launcher.hidden = false;
		const requested = new URLSearchParams(window.location.search).get('demo') === '1';
		if (!interrupted && !records().length && desktop() && (requested || !reducedMotion)) {
			start();
		}
	})();
})();
