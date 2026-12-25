const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '..', 'chat.js'), 'utf8');

function fixture(reply) {
  let serial = 0;
  const nodes = {};
  const storage = new Map();
  class Element {
    constructor(tag = 'div') {
      this.tag = tag;
      this.children = [];
      this.listeners = {};
      this.attributes = {};
      this.dataset = {};
      this.style = {transform: '', setProperty() {}};
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.textContent = '';
    }
    appendChild(node) { this.children.push(node); return node; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    querySelector(selector) { return selector === 'button[type="submit"]' ? nodes.submit : nodes[selector]; }
    querySelectorAll(selector) { return selector === 'button' ? this.children : []; }
    setAttribute(name, value) { this.attributes[name] = value; }
    hasAttribute(name) { return name in this.attributes; }
    getBoundingClientRect() { return {left: 10, top: 10, width: 68, height: 68}; }
    contains() { return false; }
    focus() { this.focused = true; }
    scrollIntoView() {}
    remove() { this.removed = true; }
  }
  for (const key of ['[data-chat-widget]', '[data-chat-panel]', '[data-chat-toggle]', '[data-chat-close]',
    '[data-chat-log]', '[data-chat-form]', '[data-chat-input]', '[data-chat-suggestions]', '[data-chat-status]',
    '[data-chat-pin]', '[data-chat-follow]', '[data-chat-motion]', 'submit']) nodes[key] = new Element();
  nodes['[data-chat-panel]'].hidden = true;
  const document = {
    hidden: false,
    querySelector: selector => nodes[selector],
    querySelectorAll: () => [],
    createElement: tag => new Element(tag),
    addEventListener() {}
  };
  const requests = [];
  const ctx = {
    document,
    Element,
    sessionStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)},
    crypto: {randomUUID: () => `synthetic-id-${++serial}`},
    fetch: async (url, options) => {
      const request = {url, options, body: JSON.parse(options.body)};
      requests.push(request);
      const result = await reply(request);
      return {ok: result.code === 200, status: result.code,
        headers: {get: () => 'application/json; charset=utf-8'}, json: async () => result.body};
    },
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    window: {setTimeout: () => 1, clearTimeout() {}},
    performance: {now: () => 0},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    matchMedia: () => ({matches: true, addEventListener() {}}),
    addEventListener() {}
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(script, ctx);
  const submit = async value => {
    nodes['[data-chat-input]'].value = value;
    nodes['[data-chat-form]'].listeners.submit({preventDefault() {}});
    await new Promise(setImmediate);
  };
  const messages = () => nodes['[data-chat-log]'].children.map(x => x.children[0].textContent);
  return {nodes, requests, submit, messages};
}

function answer(request, overrides = {}) {
  return {code: 200, body: {
    request_id: request.body.request_id, session_id: request.body.session_id,
    answer: 'Respuesta simulada', follow_up_question: null, status: 'OK',
    result_type: 'GENERAL_INFO', requires_human: false, approval_required: false,
    safe_action_status: null, ui_actions: [], ...overrides
  }};
}

test('same-origin contract, binding, session continuity and duplicate prevention', async () => {
  let release;
  const f = fixture(request => new Promise(resolve => { release = () => resolve(answer(request)); }));
  f.nodes['[data-chat-input]'].value = 'Primera';
  f.nodes['[data-chat-form]'].listeners.submit({preventDefault() {}});
  f.nodes['[data-chat-input]'].value = 'Duplicada';
  f.nodes['[data-chat-form]'].listeners.submit({preventDefault() {}});
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, '/api/chat');
  assert.equal(f.requests[0].body.channel, 'WEB');
  release(); await new Promise(setImmediate);
  assert.ok(f.messages().includes('Respuesta simulada'));
  await f.submit('Segunda'); release(); await new Promise(setImmediate);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].body.session_id, f.requests[1].body.session_id);
  assert.notEqual(f.requests[0].body.request_id, f.requests[1].body.request_id);
});

test('typed 503 is an unavailable outcome, not an answer', async () => {
  const f = fixture(() => ({code: 503, body: {error: 'TEMPORARILY_UNAVAILABLE'}}));
  await f.submit('Hola');
  assert.match(f.messages().at(-1), /no está disponible/);
  assert.ok(!f.messages().includes('Respuesta simulada'));
});

test('foreign session and unsupported action are rejected before rendering', async () => {
  const f = fixture(request => answer(request, {
    session_id: 'foreign-session', answer: '<img src=x onerror=alert(1)>',
    ui_actions: [{type: 'SEND_LEAD', target: 'contact'}]
  }));
  await f.submit('Hola');
  assert.match(f.messages().at(-1), /No pude confirmar una respuesta/);
  assert.ok(!f.messages().some(x => x.includes('<img')));
});

test('restricted capabilities, input bounds, and safe text rendering', async () => {
  const f = fixture(request => answer(request, {answer: '<b>literal</b>', status: 'FORBIDDEN'}));
  f.nodes['[data-chat-toggle]'].listeners.click();
  await f.submit('x'.repeat(4001));
  assert.equal(f.requests.length, 0);
  await f.submit('Hola');
  assert.equal(f.messages().at(-1), '<b>literal</b>');
  assert.equal(f.nodes['[data-chat-widget]'].dataset.nodeState, 'open');
});
