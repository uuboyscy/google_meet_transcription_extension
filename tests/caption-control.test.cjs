const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(specs) {
  class Element {
    constructor({ label = '', text = '', attributes = {}, icon = '', top = 720, width = 48, visible = true, onClick, onHover, menu = false }) {
      this.attributes = { 'aria-label': label, ...attributes };
      this.textContent = text;
      this.icon = icon;
      this.top = top;
      this.onClick = onClick;
      this.menu = menu;
      this.clicks = 0;
      this.width = width;
      this.visible = visible;
      this.onHover = onHover;
    }
    getAttribute(name) { return this.attributes[name] ?? null; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    getBoundingClientRect() { return { top: this.top, width: this.visible ? this.width : 0, height: this.visible ? 48 : 0 }; }
    closest(selector) { return selector.includes('data-content-type') ? this : this.menu ? {} : null; }
    dispatchEvent(event) { if (event.type === 'mouseenter') this.onHover?.(this); }
    querySelectorAll() {
      return this.icon ? [new Element({ text: this.icon })] : [];
    }
    click() { this.clicks++; this.onClick?.(this); }
  }
  const controls = specs.map((spec) => new Element(spec));
  const context = vm.createContext({
    Element,
    MouseEvent: class { constructor(type) { this.type = type; } },
    document: { querySelectorAll: () => controls },
    window: { innerHeight: 800, setTimeout, getComputedStyle: () => ({}) },
    chrome: { runtime: { onMessage: { addListener() {} } } },
  });
  const source = fs.readFileSync(`${__dirname}/../chrome_extension/content.js`, 'utf8');
  vm.runInContext(source.replace(/  initialize\(\)\.catch\([\s\S]*$/, `
    globalThis.api = { findMeetCaptionControl, captionControlState, ensureMeetCaptionsEnabled };
  })();`), context);
  return { ...context.api, controls };
}

for (const label of ['Turn on captions (c)', 'Enable captions', 'Show closed captions', '開啟字幕 (c)', '啟用字幕', '开启字幕', '字幕']) {
  test(`enables and confirms CC: ${label}`, async () => {
    const api = setup([{ label, text: 'closed_caption', attributes: { 'aria-pressed': 'false' },
      onClick: (button) => { button.attributes['aria-label'] = 'Turn off captions (c)'; } }]);
    assert.equal(api.findMeetCaptionControl(), api.controls[0]);
    assert.equal(await api.ensureMeetCaptionsEnabled(), 'enabled');
    assert.equal(api.controls[0].clicks, 1);
  });
}

test('generic Captions control supports aria-checked and concurrent requests', async () => {
  const api = setup([{ label: 'Captions', attributes: { 'aria-checked': 'false' },
    onClick: (button) => setTimeout(() => { button.attributes['aria-checked'] = 'true'; }, 10) }]);
  const first = api.ensureMeetCaptionsEnabled();
  const second = api.ensureMeetCaptionsEnabled();
  assert.equal(first, second);
  assert.equal(await first, 'enabled');
  assert.equal(api.controls[0].clicks, 1);
});

test('does not turn enabled captions off', async () => {
  for (const spec of [{ label: '關閉字幕 (c)' }, { label: 'Captions', attributes: { 'aria-pressed': 'true' } }]) {
    const api = setup([spec]);
    assert.equal(await api.ensureMeetCaptionsEnabled(), 'already-enabled');
    assert.equal(api.controls[0].clicks, 0);
  }
});

test('recognizes icon-only control, ignores caption settings and menu controls', () => {
  const api = setup([
    { label: 'Caption settings' },
    { label: '字幕設定' },
    { label: 'Captions', attributes: { 'aria-haspopup': 'menu' } },
    { label: 'Captions', menu: true },
    { label: 'Captions', top: 100 },
    { icon: 'closed_caption' },
  ]);
  assert.equal(api.findMeetCaptionControl(), api.controls[5]);
});

test('does not claim success when clicking fails to enable captions', async () => {
  const api = setup([{ label: 'Turn on captions' }]);
  assert.equal(await api.ensureMeetCaptionsEnabled(), 'unconfirmed');
  assert.equal(api.controls[0].clicks, 1);
});

function fixtureControls(name) {
  const html = fs.readFileSync(`${__dirname}/fixtures/meet-captions-${name}.html`, 'utf8');
  return [...html.matchAll(/<button ([^>]+)>([^<]*)<\/button>/g)].map(([, attrs, text]) => {
    const attributes = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    return { label: attributes['aria-label'], attributes, text };
  });
}

for (const reveal of ['hover', 'click']) {
  test(`supplied Meet toolbar: reveal by ${reveal}, enable CC without speech translation`, async () => {
    const specs = fixtureControls('expanded').map((spec) => ({
      ...spec, width: spec.label === 'Captions and translation' ? 48 : 536,
      top: spec.label === 'Captions and translation' ? 720 : 600,
      visible: spec.label === 'Captions and translation',
    }));
    const api = setup(specs);
    const launcher = api.controls.find((b) => b.attributes['aria-label'] === 'Captions and translation');
    const caption = api.controls.find((b) => b.attributes['aria-label'] === 'Turn on captions');
    launcher.attributes['aria-expanded'] = 'false';
    const expand = () => {
      for (const button of api.controls) button.visible = true;
      launcher.attributes['aria-expanded'] = 'true';
    };
    if (reveal === 'hover') launcher.onHover = expand;
    else launcher.onClick = expand;
    caption.onClick = () => {
      launcher.attributes['aria-pressed'] = 'true';
      launcher.attributes['aria-expanded'] = 'false';
      caption.visible = false;
    };
    assert.equal(await api.ensureMeetCaptionsEnabled(), 'enabled');
    assert.equal(caption.clicks, 1);
    assert.equal(launcher.clicks, reveal === 'hover' ? 0 : 1);
    for (const button of api.controls.filter((b) => ![caption, launcher].includes(b))) {
      assert.equal(button.clicks, 0);
    }
  });
}

test('supplied expanded toolbar finds wide CC action directly', async () => {
  const api = setup(fixtureControls('expanded').map((spec) => ({ ...spec, width: spec.label === 'Captions and translation' ? 48 : 536, top: 600, menu: true })));
  const caption = api.controls.find((b) => b.attributes['aria-label'] === 'Turn on captions');
  caption.onClick = () => { caption.attributes['aria-label'] = 'Turn off captions'; };
  assert.equal(api.findMeetCaptionControl(), caption);
  assert.equal(await api.ensureMeetCaptionsEnabled(), 'enabled');
});

test('combined toolbar expanded state is distinct from captions enabled state', async () => {
  const api = setup(fixtureControls('collapsed'));
  const launcher = api.controls[0];
  launcher.attributes['aria-expanded'] = 'false';
  launcher.attributes['aria-pressed'] = 'true';
  assert.equal(await api.ensureMeetCaptionsEnabled(), 'already-enabled');
  assert.equal(launcher.clicks, 0);
});
