import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/public/js/app.js', import.meta.url), 'utf8');
function fixture() {
	const records = [
		{
			id: 1,
			objectName: 'Account',
			loadedFromId: '001a',
			values: { Name: 'Edited' },
			loadedValues: { Name: 'Original' },
		},
		{ id: 2, objectName: 'Account', loadedFromId: '001b' },
		{ id: 3, objectName: 'Account' },
		{ id: 4, objectName: 'Account', loadedFromId: '001d', pendingDelete: true },
		{ id: 5, objectName: 'Account', loadedFromId: '001e', _inaccessible: true },
		{
			id: 6,
			objectName: 'Account',
			loadedFromId: '001f',
			_recordAccess: { checked: true, hasDeleteAccess: false },
		},
		{ id: 7, objectName: 'Contact', loadedFromId: '003a' },
		{ id: 8, objectName: 'Account', loadedFromId: '001h', isPending: true },
	];
	const state = {
		bulkRecords: records,
		bulkSelectedIds: new Set(),
		describeCache: { Account: { deletable: true }, Contact: { deletable: false } },
	};
	const env = { state, records, editable: true, undo: [], renders: 0, confirmations: [], approve: async () => true };
	const context = {
		canvasState: state,
		window: { SF_ORG_ID: 'org' },
		_canEditCanvasStructure: () => env.editable,
		showConfirmDialog: (options) => {
			env.confirmations.push(options);
			return env.approve();
		},
		pushUndo: (_label, fn) => env.undo.push(fn),
		renderBulkView: () => env.renders++,
		showBulkToast: () => {},
	};
	const start = source.indexOf('function bulkDeleteCandidates('),
		end = source.indexOf('async function openBulkRefreshFlow(', start);
	Object.assign(
		env,
		vm.runInNewContext(source.slice(start, end) + '\n({ bulkDeleteCandidates, openBulkDeleteFlow });', context),
	);
	return env;
}
test('bulk delete marks eligible selection, preserves edits, and undoes the whole batch once', async () => {
	const f = fixture();
	f.state.bulkSelectedIds = new Set([1, 2, 3, 6, 7]);
	assert.deepEqual(
		Array.from(f.bulkDeleteCandidates(), (r) => r.id),
		[1, 2],
	);
	await f.openBulkDeleteFlow();
	assert.equal(f.records[0].pendingDelete, true);
	assert.equal(f.records[1].pendingDelete, true);
	assert.equal(f.records[0].values.Name, 'Edited');
	assert.equal(f.records[0].loadedValues.Name, 'Original');
	for (const i of [2, 4, 5, 6, 7]) assert.equal(f.records[i].pendingDelete, undefined);
	assert.equal(f.undo.length, 1);
	assert.equal(f.renders, 1);
	assert.match(f.confirmations[0].title, /2 records/);
	f.undo[0]();
	assert.equal(f.records[0].pendingDelete, false);
	assert.equal(f.records[1].pendingDelete, false);
	assert.equal(f.records[3].pendingDelete, true);
	assert.equal(f.records[0].values.Name, 'Edited');
});
test('no selection targets all eligible records, but a draft-only selection never falls back to all', async () => {
	const f = fixture();
	assert.equal(f.bulkDeleteCandidates().length, 2);
	f.state.bulkSelectedIds = new Set([3]);
	await f.openBulkDeleteFlow();
	assert.equal(f.confirmations.length, 0);
	assert.equal(f.undo.length, 0);
});
test('cancel and read-only access leave records unchanged', async () => {
	const f = fixture();
	f.approve = async () => false;
	await f.openBulkDeleteFlow();
	assert.equal(f.undo.length, 0);
	f.editable = false;
	f.approve = async () => true;
	await f.openBulkDeleteFlow();
	assert.equal(f.confirmations.length, 1);
	assert.equal(f.records[0].pendingDelete, undefined);
});
for (const change of ['canvas', 'collection', 'permission', 'record-access', 'identity'])
	test('bulk delete rechecks ' + change + ' after confirmation', async () => {
		const f = fixture();
		f.state.bulkSelectedIds = new Set([1]);
		f.approve = async () => {
			if (change === 'canvas') f.state.currentCanvas = { id: 'other' };
			if (change === 'collection') f.state.bulkRecords = [...f.records];
			if (change === 'permission') f.editable = false;
			if (change === 'record-access') f.records[0]._recordAccess = { checked: true, hasDeleteAccess: false };
			if (change === 'identity') f.records[0].loadedFromId = 'different';
			return true;
		};
		await f.openBulkDeleteFlow();
		assert.equal(f.undo.length, 0);
		assert.equal(f.records[0].pendingDelete, undefined);
	});
