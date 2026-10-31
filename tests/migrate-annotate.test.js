import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const _src = readFileSync(new URL('../src/public/js/migrate-annotate.js', import.meta.url), 'utf8');
const _recordsCanvasSrc = readFileSync(new URL('../src/public/js/records-canvas.js', import.meta.url), 'utf8');
const _insertModalSrc = readFileSync(new URL('../src/public/js/insert-modal.js', import.meta.url), 'utf8');
const _appSrc = readFileSync(new URL('../src/public/js/app.js', import.meta.url), 'utf8');
const _sandbox = { window: {} };
vm.createContext(_sandbox);
vm.runInContext(_src, _sandbox);
const annotate = _sandbox.window.Orgloom.migrateAnnotate;

test('destination checkbox rejects source picklist text but permits explicit boolean values', () => {
	const target = { fields: [{ name: 'Active__c', type: 'boolean', createable: true }] };
	for (const value of ['Yes', 'No', 1, 'not-a-checkbox']) {
		const result = annotate.computeMigrationStatus({ values: { Active__c: value } }, target);
		assert.equal(result.status, 'blocked');
		assert.equal(result.issues[0].kind, 'boolean-mismatch');
	}
	for (const value of [true, false, 'true', 'false', ' TRUE ']) {
		assert.equal(annotate.computeMigrationStatus({ values: { Active__c: value } }, target).status, 'ready');
	}
});

function describe_(fields, recordTypes) {
	return { fields: fields || [], recordTypes: recordTypes || [] };
}
function field(name, opts) {
	opts = opts || {};
	return {
		name: name,
		label: opts.label || name,
		type: opts.type || 'string',
		createable: opts.createable !== false,
		required: !!opts.required,
		picklistValues: opts.picklistValues || [],
		picklistValuesByRecordType: opts.picklistValuesByRecordType || {},
		controllerName: opts.controllerName || null,
		controllerValues: opts.controllerValues || null,
		controllerValuesByRecordType: opts.controllerValuesByRecordType || {},
		restrictedPicklist: opts.restrictedPicklist,
	};
}
function pv(value) {
	return { value: value, label: value };
}

describe('computeMigrationStatus', () => {
	test('clean record on a compatible target is ready', () => {
		const d = describe_([field('Name', { required: true }), field('Phone')]);
		const rec = { objectName: 'Account', values: { Name: 'Acme', Phone: '555' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'ready');
		assert.equal(res.issues.length, 0);
	});

	test('field not on target -> missing-field warning (non-blocking)', () => {
		const d = describe_([field('Name', { required: true })]);
		const rec = { objectName: 'Account', values: { Name: 'Acme', Custom_X__c: 'v' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'warning');
		assert.equal(res.issues.length, 1);
		assert.equal(res.issues[0].kind, 'missing-field');
		assert.equal(res.issues[0].field, 'Custom_X__c');
	});

	test('empty value for a missing field is ignored (nothing to migrate)', () => {
		const d = describe_([field('Name', { required: true })]);
		const rec = { objectName: 'Account', values: { Name: 'Acme', Gone__c: '' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'ready');
	});

	test('required-on-create field unfilled -> blocked', () => {
		const d = describe_([field('Name', { required: true }), field('Phone')]);
		const rec = { objectName: 'Account', values: { Phone: '555' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'blocked');
		assert.equal(res.issues.length, 1);
		assert.equal(res.issues[0].kind, 'required-unfilled');
		assert.equal(res.issues[0].field, 'Name');
	});

	test('required field that IS populated does not flag', () => {
		const d = describe_([field('Name', { required: true })]);
		const rec = { objectName: 'Account', values: { Name: 'Acme' } };
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'ready');
	});

	test('non-createable compound field never blocks required-on-create', () => {
		const d = describe_([
			field('Name', { label: 'Full Name', required: true, createable: false }),
			field('LastName', { label: 'Last Name', required: true }),
		]);
		const rec = { objectName: 'Contact', values: { LastName: 'Migration Contact' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'ready');
		assert.ok(!res.issues.some((i) => i.field === 'Name'));
	});

	test('required reference field is NOT flagged (association may satisfy it)', () => {
		const d = describe_([
			field('Name', { required: true }),
			field('AccountId', { required: true, type: 'reference' }),
		]);
		const rec = { objectName: 'Contact', values: { Name: 'Bob' } };
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'ready');
	});

	test('non-required field (defaulted/optional) is not flagged', () => {
		const d = describe_([field('Status', { required: false })]);
		const rec = { objectName: 'Case', values: {} };
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'ready');
	});

	test('picklist value not in target -> warning', () => {
		const d = describe_([field('Stage', { type: 'picklist', picklistValues: [pv('Open'), pv('Closed')] })]);
		const rec = { objectName: 'Opp', values: { Stage: 'Frozen' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'warning');
		assert.equal(res.issues[0].kind, 'picklist-mismatch');
		assert.deepEqual(Array.from(res.issues[0].invalidValues), ['Frozen']);
	});

	test('multipicklist flags only the invalid members', () => {
		const d = describe_([field('Tags', { type: 'multipicklist', picklistValues: [pv('A'), pv('B')] })]);
		const rec = { objectName: 'X', values: { Tags: 'A;Z;B' } };
		const res = annotate.computeMigrationStatus(rec, d);
		assert.deepEqual(Array.from(res.issues[0].invalidValues), ['Z']);
	});

	test('value dropped from target picklist (e.g. inactive) is invalid', () => {
		const d = describe_([field('Stage', { type: 'picklist', picklistValues: [pv('Open')] })]);
		const rec = { objectName: 'Opp', values: { Stage: 'Old' } };
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'warning');
	});

	test('record-type picklist values override the generic destination options', () => {
		const d = {
			defaultRecordTypeId: '012DEFAULT',
			recordTypes: [{ developerName: 'Business', id: '012BUSINESS' }],
			fields: [
				field('Stage', {
					type: 'picklist',
					restrictedPicklist: true,
					picklistValues: [pv('GenericOnly')],
					picklistValuesByRecordType: { '012BUSINESS': [pv('BusinessOnly')] },
				}),
			],
		};
		const valid = {
			values: { Stage: 'BusinessOnly' },
			_sourceRecordTypeDeveloperName: 'Business',
		};
		const invalid = {
			values: { Stage: 'GenericOnly' },
			_sourceRecordTypeDeveloperName: 'Business',
		};

		assert.equal(annotate.computeMigrationStatus(valid, d).status, 'ready');
		assert.deepEqual(Array.from(annotate.computeMigrationStatus(invalid, d).issues[0].invalidValues), [
			'GenericOnly',
		]);
	});

	test('dependent picklist combinations are preserved while unavailable values still need mapping', () => {
		const d = describe_([
			field('Country__c', { type: 'picklist', picklistValues: [pv('USA'), pv('Canada')] }),
			field('State__c', {
				type: 'picklist',
				controllerName: 'Country__c',
				controllerValues: { USA: 0, Canada: 1 },
				picklistValues: [
					{ value: 'Arizona', label: 'Arizona', validFor: [0] },
					{ value: 'Ontario', label: 'Ontario', validFor: [1] },
				],
			}),
		]);
		const rec = { values: { Country__c: 'Canada', State__c: 'Arizona' } };
		const result = annotate.computeMigrationStatus(rec, d);
		assert.equal(result.status, 'ready');
		assert.equal(result.issues.length, 0);
		assert.deepEqual({ ...annotate.prepareMigrationValues(rec, result) }, rec.values);

		const missing = { values: { Country__c: 'Canada', State__c: 'Unavailable' } };
		const invalid = annotate.computeMigrationStatus(missing, d);
		assert.equal(invalid.status, 'warning');
		assert.equal(invalid.issues[0].field, 'State__c');
		assert.deepEqual(Array.from(invalid.issues[0].invalidValues), ['Unavailable']);
		assert.equal(annotate.prepareMigrationValues(missing, invalid).State__c, undefined);
	});

	test('an unavailable destination record type does not borrow generic picklist options', () => {
		const d = {
			defaultRecordTypeId: '012UNAVAILABLE',
			recordTypes: [],
			fields: [
				field('Stage__c', {
					type: 'picklist',
					picklistValues: [pv('GenericOnly')],
					picklistValuesByRecordType: { '012AVAILABLE': [pv('AvailableOnly')] },
				}),
			],
		};
		const result = annotate.computeMigrationStatus(
			{ _migrateRecordTypeId: '012UNAVAILABLE', values: { Stage__c: 'Legacy' } },
			d,
		);
		assert.equal(result.status, 'ready');
	});

	test('unrestricted destination picklists preserve custom source values', () => {
		const d = describe_([
			field('Flexible__c', {
				type: 'picklist',
				restrictedPicklist: false,
				picklistValues: [pv('Suggested')],
			}),
		]);
		const rec = { values: { Flexible__c: 'Customer-defined value' } };
		const annotation = annotate.computeMigrationStatus(rec, d);

		assert.equal(annotation.status, 'ready');
		assert.equal(annotate.prepareMigrationValues(rec, annotation).Flexible__c, 'Customer-defined value');
	});

	test('record type resolves by DeveloperName -> ready + resolvedRecordTypeId', () => {
		const d = describe_([field('Name', { required: true })], [{ developerName: 'Business', id: '012TARGET001' }]);
		const rec = {
			objectName: 'Account',
			values: { Name: 'Acme' },
			_sourceRecordTypeDeveloperName: 'Business',
		};
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'ready');
		assert.equal(res.resolvedRecordTypeId, '012TARGET001');
	});

	test('record type with no target match -> blocked', () => {
		const d = describe_([field('Name', { required: true })], [{ developerName: 'Other', id: '012X' }]);
		const rec = {
			objectName: 'Account',
			values: { Name: 'Acme' },
			_sourceRecordTypeDeveloperName: 'Business',
		};
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'blocked');
		assert.equal(res.issues[0].kind, 'recordtype-unresolved');
		assert.equal(res.resolvedRecordTypeId, null);
	});

	test('record type absent from target (e.g. unavailable) -> blocked', () => {
		const d = describe_([field('Name', { required: true })], []);
		const rec = {
			objectName: 'Account',
			values: { Name: 'Acme' },
			_sourceRecordTypeDeveloperName: 'Business',
		};
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'blocked');
	});

	test('blocked dominates warning in the status rollup', () => {
		const d = describe_([field('Name', { required: true })]);
		const rec = { objectName: 'Account', values: { Extra__c: 'x' } }; // missing-field warn + Name required block
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'blocked');
	});

	test('_migrateRecordTypeId override resolves an otherwise-blocked record type', () => {
		const d = describe_([field('Name', { required: true })], [{ developerName: 'Other', id: '012X' }]);
		const rec = {
			objectName: 'Account',
			values: { Name: 'Acme' },
			_sourceRecordTypeDeveloperName: 'Business', // no target match
			_migrateRecordTypeId: '012CHOSEN', // user picked one
		};
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'ready');
		assert.equal(res.resolvedRecordTypeId, '012CHOSEN');
	});

	test('_migrateClearRecordType drops the record type without blocking', () => {
		const d = describe_([field('Name', { required: true })], []);
		const rec = {
			objectName: 'Account',
			values: { Name: 'Acme' },
			_sourceRecordTypeDeveloperName: 'Business',
			_migrateClearRecordType: true,
		};
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'ready');
		assert.equal(res.resolvedRecordTypeId, null);
	});

	test('matched record (loadedFromId set) skips required-unfilled: it is an update', () => {
		const d = describe_([field('Name', { required: true })]);
		const rec = {
			objectName: 'Account',
			values: { Phone: '555' }, // Name unfilled, but...
			loadedFromId: '001TARGET', // matched to an existing target record
		};
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'warning');
		assert.ok(!res.issues.some((i) => i.kind === 'required-unfilled'));
	});

	test('_migratePicklistRemap resolves an invalid picklist value (no warning)', () => {
		const d = describe_([field('Stage', { type: 'picklist', picklistValues: [pv('Open'), pv('Closed')] })]);
		const rec = {
			objectName: 'Opp',
			values: { Stage: 'Frozen' },
			_migratePicklistRemap: { Stage: { Frozen: 'Closed' } },
		};
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'ready');
	});

	test('_migratePicklistRemap to drop ("") also resolves', () => {
		const d = describe_([field('Stage', { type: 'picklist', picklistValues: [pv('Open')] })]);
		const rec = {
			objectName: 'Opp',
			values: { Stage: 'Old' },
			_migratePicklistRemap: { Stage: { Old: '' } },
		};
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'ready');
	});

	test('partial multipicklist remap still flags the unmapped member', () => {
		const d = describe_([field('Tags', { type: 'multipicklist', picklistValues: [pv('A')] })]);
		const rec = {
			objectName: 'X',
			values: { Tags: 'A;Y;Z' },
			_migratePicklistRemap: { Tags: { Y: 'A' } }, // Z still unmapped
		};
		const res = annotate.computeMigrationStatus(rec, d);
		assert.equal(res.status, 'warning');
		assert.deepEqual(Array.from(res.issues[0].invalidValues), ['Z']);
	});

	test('Org Loom internal markers and SF system fields are ignored', () => {
		const d = describe_([field('Name', { required: true })]);
		const rec = {
			objectName: 'Account',
			values: {
				Name: 'Acme',
				attributes: { type: 'Account', url: '/services/data/vXX.X/sobjects/Account/001X' },
				Id: '001X',
				OwnerId: '005X',
				_wasLoadedFromId: '001Y',
			},
		};
		assert.equal(annotate.computeMigrationStatus(rec, d).status, 'ready');
	});
});

describe('annotateRecords + summarize', () => {
	test('records without a describe yet are pending', () => {
		const recs = [{ objectName: 'Account', values: { Name: 'A' } }];
		const out = annotate.annotateRecords(recs, {}); // no describe
		assert.equal(out[0].status, 'pending');
	});

	test('type nodes annotate to null', () => {
		const recs = [{ isTypeNode: true, objectName: 'Account' }];
		assert.equal(annotate.annotateRecords(recs, {})[0], null);
	});

	test('summarize counts by status', () => {
		const d = describe_([field('Name', { required: true })]);
		const recs = [
			{ objectName: 'Account', values: { Name: 'A' } }, // ready
			{ objectName: 'Account', values: { Extra__c: 'x' } }, // blocked (Name missing)
			{ isTypeNode: true, objectName: 'Account' }, // null
		];
		const anns = annotate.annotateRecords(recs, { Account: d });
		const counts = annotate.summarize(anns);
		assert.equal(counts.total, 2);
		assert.equal(counts.ready, 1);
		assert.equal(counts.blocked, 1);
	});
});

describe('badgeSummary: one contextual card badge', () => {
	test('ready records have no migration badge', () => {
		assert.equal(annotate.badgeSummary({ status: 'ready', issues: [] }), null);
	});

	test('blocked records use one direct fix-required label', () => {
		const badge = annotate.badgeSummary({
			status: 'blocked',
			issues: [{ kind: 'required-unfilled' }, { kind: 'missing-field' }],
		});
		assert.equal(badge.status, 'blocked');
		assert.equal(badge.label, 'fix required');
		assert.match(badge.title, /2 migration issues/);
	});

	test('unavailable fields are counted without claiming they are absent', () => {
		const badge = annotate.badgeSummary({
			status: 'warning',
			issues: [
				{ kind: 'missing-field', field: 'Source_Only__c' },
				{ kind: 'missing-field', field: 'Hidden_By_Fls__c' },
			],
		});
		assert.equal(badge.label, '2 fields unavailable');
		assert.match(badge.title, /may not exist/);
		assert.match(badge.title, /permissions may hide/);
	});

	test('picklist badge counts invalid values rather than fields', () => {
		const badge = annotate.badgeSummary({
			status: 'warning',
			issues: [
				{ kind: 'picklist-mismatch', invalidValues: ['Old', 'Legacy'] },
				{ kind: 'picklist-mismatch', invalidValues: ['Retired'] },
			],
		});
		assert.equal(badge.label, '3 values need mapping');
	});

	test('mixed warnings use a single generic issue count', () => {
		const badge = annotate.badgeSummary({
			status: 'warning',
			issues: [{ kind: 'missing-field' }, { kind: 'picklist-mismatch', invalidValues: ['Old'] }],
		});
		assert.equal(badge.label, '2 migration issues');
	});

	test('pending records use a neutral checking label', () => {
		assert.equal(annotate.badgeSummary({ status: 'pending', issues: [] }).label, 'checking...');
	});

	test('migration issue details are not rendered as competing canvas-card badges', () => {
		assert.doesNotMatch(_recordsCanvasSrc, /\.badgeSummary\(_ann\)/);
		assert.doesNotMatch(_recordsCanvasSrc, /record-migrate-badge/);
		assert.doesNotMatch(_recordsCanvasSrc, /record-orphan-badge/);
		assert.doesNotMatch(_recordsCanvasSrc, />review<\/span>/);
	});

	test('permission changes can force-refresh fields without losing the tab migration', () => {
		assert.match(_insertModalSrc, /data-orphan-refresh/);
		assert.match(_insertModalSrc, /ensureDescribe\(currentObject, \{ force: true \}\)/);
		assert.match(_insertModalSrc, /currentFields = refreshedDescribe\.fields \|\| \[\]/);
		assert.match(_appSrc, /sessionStorage\.removeItem\(_describeStorageKey\(name\)\)/);
	});
});

describe('prepareMigrationValues: destination-safe upload payload', () => {
	test('omits blank source values when updating an existing destination record', () => {
		const record = {
			_migrateMatchedId: '001TARGET',
			values: { Name: '', Phone: null, Description: '   ', Employees: 0, Active__c: false },
		};
		assert.equal(
			JSON.stringify(annotate.prepareMigrationValues(record, { issues: [] })),
			JSON.stringify({ Employees: 0, Active__c: false }),
		);
		assert.equal(record.values.Name, '');
	});

	test('preserves blank values when creating a destination record', () => {
		const record = { values: { Name: '', Description: null } };
		assert.equal(
			JSON.stringify(annotate.prepareMigrationValues(record, { issues: [] })),
			JSON.stringify({ Name: '', Description: null }),
		);
	});

	test('omits destination-missing fields instead of sending a clear or INVALID_FIELD payload', () => {
		const record = { values: { Name: 'Acme', Source_Only__c: 'must not cross' } };
		const ann = { issues: [{ kind: 'missing-field', severity: 'warning', field: 'Source_Only__c' }] };
		assert.equal(JSON.stringify(annotate.prepareMigrationValues(record, ann)), JSON.stringify({ Name: 'Acme' }));
	});

	test('drops only unresolved invalid multipicklist members', () => {
		const record = { values: { Tags__c: 'Valid;SourceOnly;AlsoValid' } };
		const ann = {
			issues: [
				{ kind: 'picklist-mismatch', severity: 'warning', field: 'Tags__c', invalidValues: ['SourceOnly'] },
			],
		};
		assert.equal(
			JSON.stringify(annotate.prepareMigrationValues(record, ann)),
			JSON.stringify({ Tags__c: 'Valid;AlsoValid' }),
		);
	});

	for (const scenario of [
		{ source: 'Apex;Data_Migration;Security', expected: 'Apex;DataOps' },
		{ source: 'DataOps;Apex;Data_Migration;Security', expected: 'DataOps;Apex' },
		{ source: 'Data_Migration;Apex;DataOps;Security', expected: 'DataOps;Apex' },
	]) {
		test(`deduplicates converging multi-select mappings in first occurrence order: ${scenario.source}`, () => {
			const record = {
				values: { Skills__c: scenario.source },
				_migratePicklistRemap: { Skills__c: { Data_Migration: 'DataOps', Security: 'DataOps' } },
			};
			const result = annotate.prepareMigrationValues(record, { issues: [] });
			assert.equal(result.Skills__c, scenario.expected);
			assert.equal(record.values.Skills__c, scenario.source);
		});
	}

	test('deduplicates translated values while preserving explicit omissions', () => {
		const record = {
			values: { Skills__c: 'Apex;Data_Migration;Security;DataOps', Removed__c: 'Security' },
			_migratePicklistRemap: {
				Skills__c: { Data_Migration: 'DataOps', Security: '' },
				Removed__c: { Security: '' },
			},
		};
		const result = annotate.prepareMigrationValues(record, { issues: [] });
		assert.equal(result.Skills__c, 'Apex;DataOps');
		assert.equal(Object.hasOwn(result, 'Removed__c'), false);
	});

	test('applies explicit remaps and target record type without mutating canvas values', () => {
		const record = {
			values: { Stage__c: 'Source', Keep__c: 'same' },
			_migratePicklistRemap: { Stage__c: { Source: 'Target' } },
		};
		const result = annotate.prepareMigrationValues(record, { issues: [], resolvedRecordTypeId: '012TARGET' });
		assert.equal(
			JSON.stringify(result),
			JSON.stringify({ Stage__c: 'Target', Keep__c: 'same', RecordTypeId: '012TARGET' }),
		);
		assert.equal(record.values.Stage__c, 'Source');
	});
});

describe('applyMigrationPlan: normal canvas materialization', () => {
	for (const scenario of [
		{ name: 'removes a link to a different matched parent', parentMatched: true },
		{ name: 'removes a link to a new parent', parentMatched: false },
		{ name: 'redirects the link to the existing parent on the canvas', parentMatched: true, includeOriginal: true },
		{ name: 'keeps a link already pointing at the existing parent', parentMatched: true, sameParent: true },
		{ name: 'keeps a blank destination relationship blank', parentMatched: true, blank: true },
		{ name: 'preserves the parent when the source parent is excluded', parentMatched: true, excluded: true },
	]) {
		test(`read-only update relationship: ${scenario.name}`, () => {
			const originalId = 'a07000000000001AAA';
			const otherId = 'a07000000000002AAA';
			const parent = {
				id: 1,
				objectName: 'Project__c',
				values: { Name: 'Source project' },
				_migrateMatchedId: scenario.parentMatched ? (scenario.sameParent ? originalId : otherId) : null,
				_migrateExcluded: !!scenario.excluded,
			};
			const milestone = {
				id: 2,
				objectName: 'Milestone__c',
				_migrateMatchedId: 'a06000000000001AAA',
				values: { Label__c: 'Updated label', project__c: 'a07SOURCE' },
			};
			const records = [parent, milestone];
			if (scenario.includeOriginal) {
				records.push({ id: 3, objectName: 'Project__c', values: {}, _migrateMatchedId: originalId });
			}
			const edges = [{ id: 4, fromId: 2, toId: 1, fieldName: 'Project__c' }];
			const baseline = {
				Id: milestone._migrateMatchedId,
				Label__c: 'Original label',
				Project__c: scenario.blank ? null : originalId.slice(0, 15),
			};
			const baselineBefore = JSON.stringify(baseline);
			annotate.applyMigrationPlan(
				records,
				edges,
				{},
				{
					['Project__c::' + originalId]: { Id: originalId, Name: 'Original project' },
					['Project__c::' + otherId]: { Id: otherId, Name: 'Other project' },
					['Milestone__c::' + milestone._migrateMatchedId]: baseline,
				},
				{
					Milestone__c: {
						fields: [
							{
								name: 'Project__c',
								type: 'reference',
								createable: true,
								updateable: false,
								nillable: false,
							},
							{ name: 'Label__c', type: 'string', updateable: true },
						],
					},
				},
			);
			assert.equal(milestone.values.Project__c, baseline.Project__c);
			assert.equal(milestone.values.project__c, undefined);
			assert.equal(milestone.values.Label__c, 'Updated label');
			assert.equal(JSON.stringify(milestone.loadedValues), baselineBefore);
			assert.equal(JSON.stringify(baseline), baselineBefore);
			if (scenario.includeOriginal || scenario.sameParent) {
				assert.equal(edges.length, 1);
				assert.equal(edges[0].toId, scenario.includeOriginal ? 3 : 1);
			} else {
				assert.equal(edges.length, 0);
			}
		});
	}

	for (const matched of [true, false]) {
		test(`allows writable relationships for ${matched ? 'updates' : 'new records with create-only relationships'}`, () => {
			const parent = { id: 1, objectName: 'Project__c', values: { Name: 'New project' } };
			const child = {
				id: 2,
				objectName: 'Milestone__c',
				values: { Project__c: 'a07SOURCE' },
				_migrateMatchedId: matched ? 'a06TARGET' : null,
			};
			const edges = [{ fromId: 2, toId: 1, fieldName: 'Project__c' }];
			annotate.applyMigrationPlan(
				[parent, child],
				edges,
				{},
				{
					'Milestone__c::a06TARGET': { Id: 'a06TARGET', Project__c: 'a07ORIGINAL' },
				},
				{
					Milestone__c: {
						fields: [
							{
								name: 'Project__c',
								type: 'reference',
								referenceTo: ['Project__c'],
								createable: true,
								updateable: matched,
							},
						],
					},
				},
			);
			assert.equal(edges.length, 1);
			assert.equal(edges[0].toId, 1);
			assert.equal(child.values.Project__c, undefined);
		});
	}

	test('preserves a read-only relationship supplied as a value without a canvas link', () => {
		const child = {
			id: 1,
			objectName: 'Milestone__c',
			values: { Project__c: 'a07SOURCE' },
			_migrateMatchedId: 'a06TARGET',
		};
		annotate.applyMigrationPlan(
			[child],
			[],
			{},
			{
				'Milestone__c::a06TARGET': { Id: 'a06TARGET', Project__c: 'a07ORIGINAL' },
			},
			{
				Milestone__c: {
					fields: [{ name: 'Project__c', type: 'reference', createable: true, updateable: false }],
				},
			},
		);
		assert.equal(child.values.Project__c, 'a07ORIGINAL');
	});

	test('refreshes source import warnings using destination field visibility, including read-only fields', () => {
		const record = {
			id: 1,
			objectName: 'Project__c',
			values: { Migration_Batch__c: 'TEST' },
			_migrateMatchedId: 'a00TARGET',
			_importSchemaWarning: { objectUnavailable: false, fields: ['Migration_Batch__c', 'Destination_Only__c'] },
		};
		annotate.applyMigrationPlan(
			[record],
			[],
			{},
			{ 'Project__c::a00TARGET': { Id: 'a00TARGET', Destination_Only__c: 'KEEP' } },
			{
				Project__c: {
					fields: [
						{ name: 'Id' },
						{ name: 'Migration_Batch__c', createable: true, updateable: true },
						{ name: 'Destination_Only__c', createable: false, updateable: false },
					],
				},
			},
		);
		assert.equal(record._importSchemaWarning, undefined);
		assert.equal(record.values.Migration_Batch__c, 'TEST');
		assert.equal(record.values.Destination_Only__c, 'KEEP');
	});

	test('warns only about unavailable values still present after omissions and field remapping', () => {
		const record = {
			id: 1,
			objectName: 'Project__c',
			// The field-mapping UI has already moved Summary__c to Migration_Notes__c.
			values: {
				Migration_Notes__c: 'Notes',
				Hidden__c: 'Omit',
				Remaining__c: 'Retained',
				attributes: {},
				_local: true,
			},
			_importSchemaWarning: { objectUnavailable: true, fields: [] },
		};
		annotate.applyMigrationPlan(
			[record],
			[],
			{
				1: {
					issues: [
						{ kind: 'missing-field', field: 'Summary__c' },
						{ kind: 'missing-field', field: 'Hidden__c' },
					],
				},
			},
			{},
			{ Project__c: { fields: [{ name: 'migration_notes__c' }] } },
		);
		assert.equal(
			JSON.stringify(record._importSchemaWarning),
			JSON.stringify({ objectUnavailable: false, fields: ['Remaining__c'] }),
		);
		assert.equal(record.values.Hidden__c, undefined);
		assert.equal(record.values.Migration_Notes__c, 'Notes');
	});

	test('merges an update over its destination baseline and removes migration metadata', () => {
		const record = {
			id: 1,
			objectName: 'Account',
			values: { Name: '', Phone: '555-0100' },
			_migrateMatchedId: '001TARGET',
			_migrateMatchResolution: 'existing',
			_wasLoadedFromId: '001SOURCE',
		};
		const result = annotate.applyMigrationPlan(
			[record],
			[],
			{ 1: { issues: [] } },
			{
				'Account::001TARGET': { Id: '001TARGET', Name: 'Destination account', Rating: 'Warm' },
			},
		);

		assert.equal(
			JSON.stringify(result),
			JSON.stringify({ updates: 1, deletes: 0, creates: 0, excluded: 0, total: 1 }),
		);
		assert.equal(record.loadedFromId, '001TARGET');
		assert.equal(
			JSON.stringify(record.loadedValues),
			JSON.stringify({ Id: '001TARGET', Name: 'Destination account', Rating: 'Warm' }),
		);
		assert.equal(
			JSON.stringify(record.values),
			JSON.stringify({ Id: '001TARGET', Name: 'Destination account', Rating: 'Warm', Phone: '555-0100' }),
		);
		assert.equal(record._migrateMatchedId, undefined);
		assert.equal(record._migrateMatchResolution, undefined);
		assert.equal(record._wasLoadedFromId, undefined);
	});

	test('keeps creates as drafts and rewrites associations to destination ids', () => {
		const account = {
			id: 1,
			objectName: 'Account',
			values: { Name: '' },
			_migrateMatchedId: '001TARGET',
		};
		const contact = {
			id: 2,
			objectName: 'Contact',
			values: { LastName: 'Person', AccountId: '001SOURCE' },
		};
		annotate.applyMigrationPlan(
			[account, contact],
			[{ fromId: 2, toId: 1, fieldName: 'AccountId' }],
			{ 1: { issues: [] }, 2: { issues: [] } },
			{ 'Account::001TARGET': { Id: '001TARGET', Name: 'Destination account' } },
			{
				Contact: {
					fields: [{ name: 'AccountId', type: 'reference', referenceTo: ['Account'], createable: true }],
				},
			},
		);

		assert.equal(contact.loadedFromId, undefined);
		assert.equal(contact.values.AccountId, '001TARGET');
		assert.equal(contact.values.LastName, 'Person');
	});

	test('keeps relationships between new records as upload instructions, not stale source ids', () => {
		const account = { id: 1, objectName: 'Account', values: { Name: 'New account' } };
		const contact = {
			id: 2,
			objectName: 'Contact',
			values: { LastName: 'Person', AccountId: '001SOURCE' },
		};
		annotate.applyMigrationPlan(
			[account, contact],
			[{ fromId: 2, toId: 1, fieldName: 'AccountId' }],
			{ 1: { issues: [] }, 2: { issues: [] } },
			{},
			{
				Contact: {
					fields: [{ name: 'AccountId', type: 'reference', referenceTo: ['Account'], createable: true }],
				},
			},
		);
		assert.equal(contact.values.AccountId, undefined);
	});

	test('does not mutate any record when a selected destination baseline is missing', () => {
		const first = { id: 1, objectName: 'Account', values: { Name: 'Draft' } };
		const second = {
			id: 2,
			objectName: 'Contact',
			values: { LastName: 'Source' },
			_migrateMatchedId: '003TARGET',
		};
		const before = JSON.stringify([first, second]);
		assert.throws(
			() => annotate.applyMigrationPlan([first, second], [], {}, {}),
			/Could not load the selected destination record/,
		);
		assert.equal(JSON.stringify([first, second]), before);
	});
});

describe('explicit migration deletions', () => {
	const destinationId = '003DESTINATION';
	function deletion(extra = {}) {
		return {
			id: 1,
			objectName: 'Contact',
			pendingDelete: true,
			values: { LastName: 'Source', Gone__c: 'source only' },
			_migrateMatchedId: destinationId,
			_migrateMatchResolution: 'existing',
			...extra,
		};
	}
	const baseline = { Id: destinationId, LastName: 'Destination', AccountId: '001ACTUAL' };
	const baselines = { ['Contact::' + destinationId]: baseline };
	test('a matched deletion uses destination values and counts separately from updates', () => {
		const record = deletion();
		const result = annotate.applyMigrationPlan([record], [], {}, baselines);
		assert.equal(result.deletes, 1);
		assert.equal(result.updates, 0);
		assert.equal(result.creates, 0);
		assert.equal(result.total, 1);
		assert.equal(record.pendingDelete, true);
		assert.equal(record.loadedFromId, destinationId);
		assert.deepEqual(JSON.parse(JSON.stringify(record.values)), baseline);
		assert.equal(record._migrateMatchedId, undefined);
	});
	test('an unmatched deletion blocks apply without mutating any records', () => {
		const records = [
			{ id: 2, objectName: 'Account', values: { Name: 'New' } },
			deletion({ _migrateMatchedId: undefined }),
		];
		const before = JSON.stringify(records);
		assert.throws(() => annotate.applyMigrationPlan(records, [], {}, {}), /Select a destination record to delete/);
		assert.equal(JSON.stringify(records), before);
	});
	test('choosing Create new explicitly clears the source deletion flag', () => {
		const record = deletion({
			_migrateMatchedId: undefined,
			_migrateMatchResolution: 'new',
			_migrateMatchIntent: 'new',
		});
		const result = annotate.applyMigrationPlan([record], [], {}, {});
		assert.equal(result.creates, 1);
		assert.equal(result.deletes, 0);
		assert.equal(record.pendingDelete, undefined);
		assert.equal(record.loadedFromId, undefined);
		assert.equal(record.values.LastName, 'Source');
	});
	test('deletions do not require mapping source values or filling destination fields', () => {
		const record = deletion();
		const schema = describe_([field('Required__c', { required: true })]);
		assert.equal(annotate.computeMigrationStatus(record, schema).status, 'ready');
		record._migrateMatchResolution = 'new';
		assert.equal(annotate.computeMigrationStatus(record, schema).status, 'blocked');
	});
	test('a deletion keeps the destination relationship instead of reparenting it', () => {
		const record = deletion();
		const parent = { id: 2, objectName: 'Account', values: { Name: 'Different' }, _migrateMatchedId: '001OTHER' };
		const edges = [{ fromId: 1, toId: 2, fieldName: 'AccountId' }];
		annotate.applyMigrationPlan(
			[record, parent],
			edges,
			{},
			{ ...baselines, 'Account::001OTHER': { Id: '001OTHER', Name: 'Different' } },
			{ Contact: describe_([field('AccountId', { type: 'reference' })]) },
		);
		assert.equal(record.values.AccountId, '001ACTUAL');
		assert.equal(edges.length, 0);
	});
	test('a missing destination baseline prevents staging a delete', () => {
		const record = deletion();
		const before = JSON.stringify(record);
		assert.throws(() => annotate.applyMigrationPlan([record], [], {}, {}), /Could not load/);
		assert.equal(JSON.stringify(record), before);
	});
	test('excluded deletions are removed from the destination plan', () => {
		const records = [
			deletion({ _migrateExcluded: true }),
			{ id: 2, objectName: 'Account', values: { Name: 'New' } },
		];
		const result = annotate.applyMigrationPlan(records, [], {}, {});
		assert.equal(result.deletes, 0);
		assert.equal(result.excluded, 1);
		assert.equal(records.length, 1);
	});
});
