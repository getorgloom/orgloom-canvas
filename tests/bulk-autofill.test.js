import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(here, '../src/public/js/bulk-autofill.js'), 'utf8');

function harness({
	records,
	describes = {},
	associations = [],
	ensureDescribe,
	getSmartDefault,
	sampleValueForField,
	autoFillAllowed = true,
	confirmResult = true,
	canCommit = () => true,
} = {}) {
	const toasts = [];
	let capabilityRefreshes = 0;
	let confirmations = 0;
	let lastConfirmation = null;
	// Existing fixtures represent writable fields unless they override permissions.
	const describedFields = Object.fromEntries(
		Object.entries(describes).map(([name, describe]) => [
			name,
			{
				...describe,
				fields: describe.fields.map((field) => ({ createable: true, updateable: true, ...field })),
			},
		]),
	);
	const state = { bulkRecords: records || [], bulkAssociations: associations, describeCache: describedFields };
	const window = {};
	vm.runInNewContext(source, { window, Map, Set, Promise, JSON, Number });
	const api = window.OrgLoom.bulkAutofill.mount({
		canCommit,
		canvasState: state,
		csrfFetch: async () => ({
			ok: autoFillAllowed,
			status: autoFillAllowed ? 200 : 403,
			json: async () =>
				autoFillAllowed ? { ok: true } : { message: 'Ask an admin to grant Auto-fill permission.' },
		}),
		ensureDescribe: ensureDescribe || (async (name) => state.describeCache[name]),
		fieldTypeFilter: () => () => true,
		getSmartDefault: getSmartDefault || (() => null),
		renderBulkView: () => {},
		sampleValueForField:
			sampleValueForField || ((field) => (field.sample === undefined ? `sample-${field.name}` : field.sample)),
		showBulkToast: (message, kind) => toasts.push({ message, kind }),
		showConfirmDialog: async (options) => {
			confirmations += 1;
			lastConfirmation = options;
			return confirmResult;
		},
		loadSmartDefaults: async () => {},
		refreshCapabilities: async () => {
			capabilityRefreshes += 1;
		},
	});
	return {
		api,
		state,
		toasts,
		get capabilityRefreshes() {
			return capabilityRefreshes;
		},
		get confirmations() {
			return confirmations;
		},
		get lastConfirmation() {
			return lastConfirmation;
		},
	};
}

async function settleFill(api, scope = 'all') {
	await api.bulkAutoFill(scope, 'all', { silent: true });
	for (let i = 0; i < 3; i++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

test('AF-038: an FLS-hidden field absent from describe is never generated', async () => {
	const record = { id: 1, objectName: 'Secret__c', values: {} };
	const { api } = harness({
		records: [record],
		describes: { Secret__c: { fields: [{ name: 'Visible__c', required: false }] } },
	});
	await settleFill(api);
	assert.equal(record.values.Visible__c, 'sample-Visible__c');
	assert.equal(Object.hasOwn(record.values, 'Hidden_By_FLS__c'), false);
});

test('AF-050: a describe failure is atomic across the whole fill', async () => {
	const records = [
		{ id: 1, objectName: 'Good__c', values: {} },
		{ id: 2, objectName: 'Broken__c', values: {} },
	];
	const { api } = harness({
		records,
		describes: { Good__c: { fields: [{ name: 'Name', required: true }] } },
		ensureDescribe: async (name) => {
			if (name === 'Broken__c') {
				throw new Error('synthetic describe failure');
			}
		},
	});
	await settleFill(api, 'required');
	assert.deepEqual(
		records.map((record) => record.values),
		[{}, {}],
	);
});

test('AF-051: fill required handles 9,999 drafts without truncation', async () => {
	const records = Array.from({ length: 9_999 }, (_, index) => ({
		id: index + 1,
		objectName: 'Scale__c',
		values: {},
	}));
	const { api } = harness({
		records,
		describes: { Scale__c: { fields: [{ name: 'Required__c', required: true }] } },
	});
	await settleFill(api, 'required');
	assert.equal(records.filter((record) => record.values.Required__c).length, 9_999);
});

test('AF-055: preview separates fillable required fields from unresolved relationships', () => {
	const record = { id: 1, objectName: 'Work__c', values: {} };
	const { api } = harness({
		records: [record],
		describes: {
			Work__c: {
				fields: [
					{ name: 'Name', label: 'Name', required: true, type: 'string' },
					{ name: 'Customer__c', label: 'Customer', required: true, type: 'reference' },
					{ name: 'Milestone__c', label: 'Milestone', required: true, type: 'reference' },
				],
			},
		},
		associations: [{ fromId: 1, toId: 2, fieldName: 'Customer__c' }],
	});

	const summary = JSON.parse(JSON.stringify(api.summarizeAutoFillTargets([record], 'required', 'both')));
	assert.deepEqual(summary, {
		fillableFields: 1,
		unresolvedRelationships: 1,
		relationshipLabels: ['Milestone'],
	});
});

test('AF-056: result toast reports required relationships that still need connections', async () => {
	const record = { id: 1, objectName: 'Project__c', values: {} };
	const { api, toasts } = harness({
		records: [record],
		describes: {
			Project__c: {
				fields: [
					{ name: 'Name', required: true, type: 'string' },
					{ name: 'Customer__c', required: true, type: 'reference', sample: null },
				],
			},
		},
	});

	await api.bulkAutoFill('required', 'both');
	for (let i = 0; i < 3; i++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.equal(record.values.Name, 'sample-Name');
	assert.equal(Object.hasOwn(record.values, 'Customer__c'), false);
	assert.match(toasts.at(-1).message, /1 required relationship still needs a canvas connection\./);
});

test('Auto-fill changes nothing when permission is revoked before execution', async () => {
	const record = { id: 1, objectName: 'Account', values: {} };
	const result = harness({
		records: [record],
		describes: { Account: { fields: [{ name: 'Name', required: true }] } },
		autoFillAllowed: false,
	});

	assert.equal(await result.api.bulkAutoFill('required', 'both', { silent: true }), false);
	assert.deepEqual({ ...record.values }, {});
	assert.equal(result.capabilityRefreshes, 1);
	assert.match(result.toasts.at(-1).message, /Ask an admin to grant Auto-fill permission/);
});

test('the reviewed modal can skip a second fill confirmation', async () => {
	const record = { id: 1, objectName: 'Account', values: {} };
	const result = harness({
		records: [record],
		describes: { Account: { fields: [{ name: 'Name', required: true }] } },
	});

	assert.equal(await result.api.bulkAutoFill('required', 'both', { skipConfirm: true }), true);
	assert.equal(result.confirmations, 0);
	assert.equal(record.values.Name, 'sample-Name');
});

test('draft-only clear can skip confirmation after review while loaded-record clear still confirms', async () => {
	const draft = { id: 1, objectName: 'Account', values: { Name: 'Draft' } };
	const loaded = {
		id: 2,
		objectName: 'Account',
		loadedFromId: '001000000000001AAA',
		values: { Name: 'Existing' },
	};
	const result = harness({ records: [draft, loaded] });

	assert.equal(await result.api.bulkClearAllFields({ tempIds: [draft.id], skipConfirm: true }), true);
	assert.equal(result.confirmations, 0);
	assert.equal(Object.keys(draft.values).length, 0);

	assert.equal(await result.api.bulkClearAllFields({ tempIds: [loaded.id], includeLoaded: true }), true);
	assert.equal(result.confirmations, 1);
	assert.equal(Object.keys(loaded.values).length, 0);
	assert.equal(result.lastConfirmation.title, 'Clear fields?');
	assert.equal(result.lastConfirmation.message, 'The next upload will clear field values for 1 Salesforce record.');
	assert.doesNotMatch(result.lastConfirmation.message, /What this does|Wipe every field value|Undo/);
});

test('auto-fill does not apply after the canvas or session changes while metadata loads', async () => {
	for (const transition of ['canvas', 'records', 'session']) {
		let finish,
			canEdit = true;
		const record = { id: 1, objectName: 'Account', values: {} };
		const h = harness({
			records: [record],
			describes: { Account: { fields: [{ name: 'Name', required: true }] } },
			canCommit: () => canEdit,
			ensureDescribe: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		});
		const pending = h.api.bulkAutoFill('required', 'both', { skipConfirm: true });
		await new Promise((resolve) => setImmediate(resolve));
		if (transition === 'canvas') {
			h.state.currentCanvas = { id: 'replacement' };
		}
		if (transition === 'records') {
			h.state.bulkRecords = [];
		}
		if (transition === 'session') {
			canEdit = false;
		}
		finish();
		await pending;
		assert.deepEqual({ ...record.values }, {});
		assert.match(h.toasts.at(-1).message, /session changed/);
	}
});

test('clear fields checks editing-session ownership after the permission request', async () => {
	let canEdit = true;
	const record = { id: 1, objectName: 'Account', values: { Name: 'Preserve' } };
	const h = harness({ records: [record], canCommit: () => canEdit });
	const pending = h.api.bulkClearAllFields({ skipConfirm: true });
	canEdit = false;
	await pending;
	assert.deepEqual({ ...record.values }, { Name: 'Preserve' });
	assert.match(h.toasts.at(-1).message, /session changed/);
});

for (const objectName of ['Account', 'Contact']) {
	test(objectName + ' auto-fill skips PhotoUrl and other non-writable fields in preview and values', async () => {
		const record = { id: 1, objectName, values: {} };
		const fields = [
			{ name: 'Name', type: 'string', createable: true, updateable: true },
			{ name: 'PhotoUrl', type: 'url', createable: false, updateable: false },
			{ name: 'Formula__c', calculated: true },
			{ name: 'Sequence__c', autoNumber: true },
			{ name: 'Unknown__c', createable: undefined, updateable: undefined },
			{ name: 'ReadOnlyLookup__c', type: 'reference', createable: false, updateable: false },
		];
		const { api } = harness({
			records: [record],
			describes: { [objectName]: { fields } },
			getSmartDefault: () => '005000000000001AAA',
		});
		assert.equal(api.summarizeAutoFillTargets([record], 'all', 'both').fillableFields, 1);
		assert.equal(api.summarizeAutoFillTargets([record], 'all', 'both').unresolvedRelationships, 0);
		await settleFill(api);
		assert.deepEqual({ ...record.values }, { Name: 'sample-Name' });
	});
}
test('auto-fill uses create permissions for drafts and update permissions for loaded records', async () => {
	const draft = { id: 1, objectName: 'Account', values: {} };
	const loaded = { id: 2, objectName: 'Account', loadedFromId: '001000000000001AAA', values: {} };
	const { api } = harness({
		records: [draft, loaded],
		describes: {
			Account: {
				fields: [
					{ name: 'CreateOnly__c', createable: true, updateable: false },
					{ name: 'UpdateOnly__c', createable: false, updateable: true },
				],
			},
		},
	});
	await api.bulkAutoFill('all', 'both', { silent: true, includeLoaded: true });
	assert.deepEqual({ ...draft.values }, { CreateOnly__c: 'sample-CreateOnly__c' });
	assert.deepEqual({ ...loaded.values }, { UpdateOnly__c: 'sample-UpdateOnly__c' });
});
test('auto-fill cannot set User.IsActive without write permission', async () => {
	const record = { id: 1, objectName: 'User', values: {} };
	const { api } = harness({
		records: [record],
		describes: { User: { fields: [{ name: 'IsActive', createable: false, updateable: false }] } },
	});
	await settleFill(api);
	assert.deepEqual({ ...record.values }, {});
});
