import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(here, '../src/public/js/preflight.js'), 'utf8');

function api(records, associations, describeCache = {}, deferredReferences = false) {
	const window = { OrgLoom: { platform: { upload: { deferredReferences } } } };
	vm.runInNewContext(source, { window, Set, Map, Date, isFinite });
	return window.OrgLoom.preflight.mount({
		canvasState: { bulkRecords: records, bulkAssociations: associations, describeCache, selectedObjects: [] },
		isRecordModified: () => true,
		recordOrdinal: () => 1,
	});
}

test('upload preview identifies every member of a two-record reference cycle', () => {
	const pf = api(
		[
			{ id: 1, objectName: 'Account' },
			{ id: 2, objectName: 'Account' },
		],
		[
			{ fromId: 1, toId: 2, fieldName: 'ParentId' },
			{ fromId: 2, toId: 1, fieldName: 'ParentId' },
		],
	);
	const result = pf.computeUploadOrder(new Set(), new Set([1, 2]), new Set());
	assert.deepEqual([...result.cycleIds].sort(), [1, 2]);
});

const consultantFields = (overrides = {}) => ({
	Consultant__c: {
		fields: [
			{
				name: 'Manager__c',
				type: 'reference',
				nillable: true,
				updateable: true,
				referenceTo: ['Consultant__c'],
				...overrides,
			},
		],
	},
});
const consultants = [
	{ id: 1, objectName: 'Consultant__c' },
	{ id: 2, objectName: 'Consultant__c' },
];
const cycle = [
	{ fromId: 1, toId: 2, fieldName: 'Manager__c' },
	{ fromId: 2, toId: 1, fieldName: 'Manager__c' },
];

test('native nullable cycles are allowed without changing canvas relationships', () => {
	const before = JSON.stringify(cycle);
	const result = api(consultants, cycle, consultantFields(), true).computeUploadOrder();
	assert.equal(result.cycleIds.size, 0);
	assert.equal(
		result.creates.reduce((count, row) => count + row.upload, 0),
		2,
	);
	assert.equal(JSON.stringify(cycle), before);
	assert.equal(api(consultants, cycle, consultantFields()).computeUploadOrder().cycleIds.size, 2);
});

test('required, non-updateable, unavailable or wrong-target cycles remain blocked', () => {
	for (const metadata of [
		consultantFields({ nillable: false }),
		consultantFields({ updateable: false }),
		{},
		consultantFields({ referenceTo: ['Account'] }),
	]) {
		assert.equal(api(consultants, cycle, metadata, true).computeUploadOrder().cycleIds.size, 2);
	}
});

test('one nullable edge can break a mixed required cycle after unrelated dependencies resolve', () => {
	const metadata = consultantFields();
	metadata.Consultant__c.fields.push({
		name: 'Required__c',
		type: 'reference',
		nillable: false,
		updateable: true,
		referenceTo: ['Consultant__c'],
	});
	const links = [
		cycle[0],
		{ ...cycle[1], fieldName: 'Required__c' },
		{ fromId: 1, toId: 3, fieldName: 'Required__c' },
	];
	const records = [...consultants, { id: 3, objectName: 'Consultant__c' }, { id: 4, objectName: 'Consultant__c' }];
	links.push({ fromId: 4, toId: 2, fieldName: 'Required__c' });
	const result = api(records, links, metadata, true).computeUploadOrder();
	assert.equal(result.cycleIds.size, 0);
	assert.equal(
		result.creates.reduce((count, row) => count + row.upload, 0),
		4,
	);
});

test('resolving an optional cycle does not hide an independent required cycle', () => {
	const metadata = consultantFields();
	metadata.Consultant__c.fields.push({
		name: 'Required__c',
		type: 'reference',
		nillable: false,
		updateable: true,
		referenceTo: ['Consultant__c'],
	});
	const records = [...consultants, { id: 3, objectName: 'Consultant__c' }, { id: 4, objectName: 'Consultant__c' }];
	const links = [
		...cycle,
		{ fromId: 3, toId: 4, fieldName: 'Required__c' },
		{ fromId: 4, toId: 3, fieldName: 'Required__c' },
	];
	assert.deepEqual([...api(records, links, metadata, true).computeUploadOrder().cycleIds].sort(), [3, 4]);
});

test('an acyclic parent-child chain reports no cycle', () => {
	const pf = api(
		[
			{ id: 1, objectName: 'Account' },
			{ id: 2, objectName: 'Contact' },
		],
		[{ fromId: 2, toId: 1, fieldName: 'AccountId' }],
	);
	const result = pf.computeUploadOrder(new Set(), new Set([1, 2]), new Set());
	assert.equal(result.cycleIds.size, 0);
});
