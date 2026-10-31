import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/public/js/insert-modal.js', import.meta.url), 'utf8');
const start = source.indexOf('function autoFillFields(');
const end = source.indexOf('modal.querySelector(\'[data-editor-element="modal-submit"]\')', start);

for (const mode of ['new', 'existing']) {
	test(`editor auto-fill respects ${mode} field permissions, including validation-rule suggestions`, () => {
		let populated;
		const context = {
			modalEditMode: mode,
			currentFields: [
				{ name: 'PhotoUrl', createable: false, updateable: false },
				{ name: 'CreateOnly', createable: true, updateable: false },
				{ name: 'UpdateOnly', createable: false, updateable: true },
				{ name: 'Formula', createable: true, updateable: true, calculated: true },
				{ name: 'Unknown' },
			],
			currentRules: [],
			fieldTypeFilter: () => () => true,
			sampleValueForField: (field) => `sample-${field.name}`,
			tryFixValidationRules: (values) => {
				values.PhotoUrl = 'invalid-suggestion';
			},
			editorTouchedFields: new Set(),
			populateForm: (values) => {
				populated = { ...values };
			},
			refreshEditorValidation: () => {},
		};
		vm.runInNewContext(source.slice(start, end) + '\nautoFillFields("all", "both");', context);
		const field = mode === 'new' ? 'CreateOnly' : 'UpdateOnly';
		assert.deepEqual(populated, { [field]: `sample-${field}` });
		assert.deepEqual([...context.editorTouchedFields], [field]);
	});
}
