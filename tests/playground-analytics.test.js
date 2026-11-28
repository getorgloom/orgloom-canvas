import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../src/public/js/playground-analytics.js', import.meta.url), 'utf8');
function setup({ mock = true, navigator = {}, capture } = {}) {
	const calls = [];
	let click;
	const window = { ORGLOOM_MOCK: mock, posthog: { capture: capture || ((...args) => calls.push(args)) } };
	const storage = new Map();
	window.sessionStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
	vm.runInNewContext(source, {
		window,
		navigator,
		document: {
			addEventListener(_type, handler) {
				click = handler;
			},
		},
	});
	return { calls, click, window };
}

test('playground actions use static names without DOM text, IDs, or field values', () => {
	const a = setup();
	a.click({
		isTrusted: true,
		target: {
			textContent: 'Private customer',
			value: 'secret',
			closest: (selector) =>
				selector === '[data-editor-element="modal-submit"]' ? { dataset: { recordId: 'private-id' } } : null,
		},
	});
	assert.equal(a.calls.length, 2);
	assert.equal(a.calls[0][0], 'playground_action_clicked');
	assert.deepEqual(JSON.parse(JSON.stringify(a.calls[0][1])), {
		action: 'save_record_draft',
		page_path: '/playground',
	});
});

test('only a real visitor action counts as the first action, once per session', () => {
	const a = setup();
	const event = {
		isTrusted: false,
		target: { closest: (selector) => (selector === '[data-pending-pick-load]' ? {} : null) },
	};
	a.click(event);
	assert.equal(a.calls.length, 0);
	event.isTrusted = true;
	a.click(event);
	a.click(event);
	assert.equal(a.calls.filter(([name]) => name === 'playground_first_action').length, 1);
	assert.equal(a.calls.find(([name]) => name === 'playground_first_action')[1].action, 'import_record');
});

test('unknown and programmatically repeated clicks do not generate action events', () => {
	const a = setup();
	a.click({ isTrusted: false, target: { closest: () => ({}) } });
	a.click({ isTrusted: true, target: { closest: () => null } });
	assert.equal(a.calls.length, 0);
});

test('tracking is limited to the demo and respects browser privacy signals', () => {
	assert.equal(setup({ mock: false }).click, undefined);
	assert.equal(setup({ navigator: { doNotTrack: '1' } }).click, undefined);
	assert.equal(setup({ navigator: { globalPrivacyControl: true } }).click, undefined);
});

test('missing or failing analytics cannot break a playground click', () => {
	const a = setup({
		capture: () => {
			throw new Error('blocked');
		},
	});
	const event = { isTrusted: true, target: { closest: () => ({}) } };
	assert.doesNotThrow(() => a.click(event));
	delete a.window.posthog;
	assert.doesNotThrow(() => a.click(event));
});
