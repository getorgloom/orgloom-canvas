import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/public/js/cy-interactions.js', import.meta.url), 'utf8');
function events() {
	const listeners = new Map();
	return {
		listeners,
		addEventListener(type, handler) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type).add(handler);
		},
		removeEventListener(type, handler) {
			listeners.get(type)?.delete(handler);
		},
		emit(type, event = {}) {
			for (const handler of listeners.get(type) || []) handler({ target: this, ...event });
		},
	};
}
function harness() {
	const window = events(),
		document = { ...events(), hidden: false, documentElement: {} };
	const boxes = new Set(),
		frames = new Map(),
		selections = [];
	let seq = 0;
	const container = {
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }),
		appendChild(box) {
			boxes.add(box);
			box.parentNode = this;
		},
		removeChild(box) {
			boxes.delete(box);
			box.parentNode = null;
		},
	};
	document.createElement = () => ({
		style: {},
		remove() {
			this.parentNode?.removeChild(this);
		},
	});
	const cy = { ...events(), pan: () => ({ x: 0, y: 0 }), zoom: () => 1, panBy() {}, elements: () => [node] };
	cy.on = cy.addEventListener;
	const node = { boundingBox: () => ({ x1: 30, y1: 30, x2: 50, y2: 50 }) };
	vm.runInNewContext(source, {
		window,
		document,
		requestAnimationFrame: (fn) => {
			frames.set(++seq, fn);
			return seq;
		},
		cancelAnimationFrame: (id) => frames.delete(id),
	});
	window.OrgLoom.cyInteractions
		.mount({ getCanvasSpaceHeld: () => false, setCanvasMiddleMousePanning() {} })
		.attachCyMarqueeSelect(cy, container, (hits, additive) => selections.push({ hits, additive }));
	const start = (additive = false) =>
		cy.emit('tapstart', { target: cy, originalEvent: { button: 0, clientX: 10, clientY: 10, shiftKey: additive } });
	const drag = () => cy.emit('tapdrag', { originalEvent: { clientX: 195, clientY: 195 } });
	return { window, document, cy, boxes, frames, selections, start, drag, node };
}

for (const trigger of [
	'mouseup',
	'pointerup',
	'pointercancel',
	'mouseleave',
	'blur',
	'pagehide',
	'visibilitychange',
	'released-on-return',
]) {
	test(`marquee ends on ${trigger}, retains selected records, and stops auto-pan`, () => {
		const h = harness();
		h.start(true);
		h.drag();
		assert.equal(h.boxes.size, 1);
		assert.equal(h.frames.size, 1);
		if (trigger === 'blur' || trigger === 'pagehide') h.window.emit(trigger);
		else if (trigger === 'visibilitychange') {
			h.document.hidden = true;
			h.document.emit(trigger);
		} else if (trigger === 'released-on-return') h.document.emit('pointermove', { buttons: 0 });
		else h.document.emit(trigger, { button: 0, relatedTarget: null });
		assert.equal(h.boxes.size, 0);
		assert.equal(h.frames.size, 0);
		assert.equal(h.selections.length, 1);
		assert.equal(h.selections[0].hits[0], h.node);
		assert.equal(h.selections[0].additive, true);
		h.cy.emit('tapend');
		h.document.emit('mouseup');
		assert.equal(h.selections.length, 1, 'Duplicate end events must not clear selection');
	});
}

test('moving between canvas elements or while held does not end selection', () => {
	const h = harness();
	h.start();
	h.drag();
	h.document.emit('mouseleave', { target: {}, relatedTarget: null });
	h.document.emit('pointermove', { buttons: 1 });
	h.document.emit('mouseup', { button: 2 });
	h.document.emit('visibilitychange');
	assert.equal(h.boxes.size, 1);
	assert.equal(h.selections.length, 0);
	h.cy.emit('tapend', { originalEvent: { clientX: 100, clientY: 100 } });
	assert.equal(h.boxes.size, 0);
	assert.equal(h.selections[0].hits[0], h.node);
});

test('a new drag clears a missed old gesture and destroy removes listeners and overlay', () => {
	const h = harness();
	h.start();
	h.drag();
	h.start();
	assert.equal(h.boxes.size, 1);
	assert.equal(h.selections.length, 1);
	h.drag();
	h.cy.emit('destroy');
	assert.equal(h.boxes.size, 0);
	assert.equal(h.frames.size, 0);
	for (const target of [h.window, h.document]) {
		assert.equal(
			[...target.listeners.values()].reduce((n, handlers) => n + handlers.size, 0),
			0,
		);
	}
	assert.equal(h.selections.length, 1, 'Destroy must not apply a stale selection');
});
