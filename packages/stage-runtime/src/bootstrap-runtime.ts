/**
 * The fixed, audited Stage frame runtime. These exact bytes are the only script a declarative frame executes;
 * the CSP pins them by SHA-256, so any edit here changes `BOOTSTRAP_SCRIPT_HASH` and the renderer version.
 *
 * Rules for this file: plain ES2017, no template interpolation, no `eval`/`Function`/`innerHTML`/`setAttribute`
 * with model-supplied names. Attribute names come from fixed tables; values are numbers, tone classes, `#rrggbb`
 * colours, enumerated keywords or validated path data. Text goes through `textContent` only.
 */

export const RUNTIME_VERSION = 'agora-declarative-1.0.0'

/** Audited rules and a fixed token map. Emitted inside `<style nonce>`. */
export const BOOTSTRAP_STYLES = [
  ':root{--bg:#f6f4ed;--card:#fffef9;--fg:#292b26;--muted:#68695f;--accent:#a74527;--border:#d9d7cc;--line:#afafa1;',
  '--sage:#396c5a;--quiet:#eceae1;--warm:#f6e8dc;--leaf:#e3eee5;',
  "--sans:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,Arial,sans-serif;",
  "--mono:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color-scheme:light}",
  'html,body{margin:0;padding:0;background:transparent;color:var(--fg);font:14px/1.45 var(--sans);overflow-x:hidden}',
  '#agora-root{display:block;padding:2px}',
  'svg{display:block;width:100%;height:auto;max-width:100%;overflow:visible}',
  '.f-ink{fill:var(--fg)}.f-muted{fill:var(--muted)}.f-accent{fill:var(--accent)}.f-sage{fill:var(--sage)}',
  '.f-line{fill:var(--line)}.f-border{fill:var(--border)}.f-surface{fill:var(--card)}.f-quiet{fill:var(--quiet)}',
  '.f-warm{fill:var(--warm)}.f-leaf{fill:var(--leaf)}.f-none{fill:none}',
  '.s-ink{stroke:var(--fg)}.s-muted{stroke:var(--muted)}.s-accent{stroke:var(--accent)}.s-sage{stroke:var(--sage)}',
  '.s-line{stroke:var(--line)}.s-border{stroke:var(--border)}.s-surface{stroke:var(--card)}.s-quiet{stroke:var(--quiet)}',
  '.s-warm{stroke:var(--warm)}.s-leaf{stroke:var(--leaf)}.s-none{stroke:none}',
  '.c-ink{color:var(--fg)}.c-muted{color:var(--muted)}.c-accent{color:var(--accent)}.c-sage{color:var(--sage)}',
  '.c-line{color:var(--line)}.c-border{color:var(--border)}.c-surface{color:var(--card)}.c-quiet{color:var(--quiet)}',
  '.c-warm{color:var(--warm)}.c-leaf{color:var(--leaf)}',
  '.d{display:flex;flex-direction:column;min-width:0}.d.row{flex-direction:row}.d.wrap{flex-wrap:wrap}',
  '.a-start{align-items:flex-start}.a-center{align-items:center}.a-end{align-items:flex-end}.a-stretch{align-items:stretch}',
  '.j-start{justify-content:flex-start}.j-center{justify-content:center}.j-end{justify-content:flex-end}.j-between{justify-content:space-between}',
  '.boxed{border:1px solid var(--border);border-radius:10px;background:var(--card)}',
  '.sp{display:inline}.w-medium{font-weight:500}.w-semibold{font-weight:600}.mono{font-family:var(--mono)}',
  '.z-sm{font-size:12px}.z-md{font-size:14px}.z-lg{font-size:17px}',
  'text{font-family:var(--sans);fill:var(--fg)}text.mono{font-family:var(--mono)}',
  'button{font:500 13px/1 var(--sans);color:var(--fg);background:var(--card);border:1px solid var(--border);',
  'border-radius:8px;padding:8px 12px;min-height:32px;cursor:pointer}',
  'button.primary{background:var(--accent);border-color:var(--accent);color:var(--card)}',
  'button.ghost{background:transparent}button:disabled{opacity:.5;cursor:default}',
  'button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
  'label.rg{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted);min-width:140px}',
  'label.rg span{display:flex;justify-content:space-between;gap:8px}label.rg output{font-family:var(--mono);color:var(--fg)}',
  'input[type=range]{width:100%;accent-color:var(--accent)}',
  '.hidden{display:none!important}',
  '@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}',
].join('')

export const BOOTSTRAP_RUNTIME = `(function () {
'use strict';
var SVG = 'http://www.w3.org/2000/svg';
var MIN_H = 120, MAX_H = 720, JITTER = 2, MAX_ACTION_BYTES = 4096, PER_SECOND = 10, PER_ATTEMPT = 200;
var TONES = { ink: 1, muted: 1, accent: 1, sage: 1, line: 1, border: 1, surface: 1, quiet: 1, warm: 1, leaf: 1, none: 1 };
var HEX = /^#[0-9a-fA-F]{6}$/;
var OP = /^[a-z][a-z0-9_.-]{0,47}$/;
var KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
var PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\\s+eE-]+$/;
var bootEl = document.getElementById('agora-boot');
var root = document.getElementById('agora-root');
var boot;
try { boot = JSON.parse(bootEl.textContent); } catch (e) { return; }
bootEl.parentNode.removeChild(bootEl);
var spec = boot.spec, mount = boot.mount;
var initial = {}, state = {};
Object.keys(spec.state).forEach(function (k) { initial[k] = spec.state[k]; state[k] = spec.state[k]; });
var port = null, outSeq = 0, inSeq = 0, frozen = false, disposed = false, themeRev = -1;
var sentTimes = [], sentTotal = 0, updaters = [], nodeCount = 0;

function send(type, body) {
  if (!port || disposed) return;
  outSeq += 1;
  try { port.postMessage({ v: 1, mount: mount, seq: outSeq, type: type, body: body }); } catch (e) { /* closed */ }
}
function fail(message) { send('error', { message: String(message).slice(0, 200) }); }

function finite(v) { return typeof v === 'number' && isFinite(v); }
function num(v) {
  if (finite(v)) return v;
  if (v && typeof v === 'object' && typeof v.$state === 'string') {
    var s = state[v.$state];
    var n = typeof s === 'number' ? s : typeof s === 'boolean' ? (s ? 1 : 0) : Number(s);
    if (!isFinite(n)) n = 0;
    var out = n * (finite(v.scale) ? v.scale : 1) + (finite(v.offset) ? v.offset : 0);
    return isFinite(out) ? Math.max(-100000, Math.min(100000, out)) : 0;
  }
  return 0;
}
function str(v) {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof v.$state === 'string') {
    var s = state[v.$state];
    var t = typeof s === 'number' ? String(Math.round(s * 1000) / 1000) : String(s);
    return (typeof v.prefix === 'string' ? v.prefix : '') + t + (typeof v.suffix === 'string' ? v.suffix : '');
  }
  return '';
}
function bound(v) { return !!(v && typeof v === 'object' && typeof v.$state === 'string'); }
function test(c) {
  if (!c) return true;
  var s = state[c.$state];
  if (c.eq !== undefined && s !== c.eq) return false;
  if (c.ne !== undefined && s === c.ne) return false;
  if (finite(c.gt) && !(Number(s) > c.gt)) return false;
  if (finite(c.lt) && !(Number(s) < c.lt)) return false;
  return true;
}

function setNum(el, attr, v) {
  if (v === undefined) return;
  var apply = function () { el.setAttribute(attr, String(num(v))); };
  apply();
  if (bound(v)) updaters.push(apply);
}
function paint(el, kind, v) {
  if (v === undefined) return;
  if (typeof v === 'string' && TONES[v] === 1) el.classList.add(kind + '-' + v);
  else if (typeof v === 'string' && HEX.test(v)) el.setAttribute(kind === 'f' ? 'fill' : 'stroke', v);
}
function common(el, n) {
  paint(el, 'f', n.fill);
  paint(el, 's', n.stroke);
  setNum(el, 'stroke-width', n.strokeWidth);
  setNum(el, 'opacity', n.opacity);
  if (typeof n.label === 'string' && n.label) {
    var t = document.createElementNS(SVG, 'title');
    t.textContent = n.label;
    el.appendChild(t);
  }
}
function visibility(el, n) {
  if (!n.show) return;
  var apply = function () { el.classList.toggle('hidden', !test(n.show)); };
  apply();
  updaters.push(apply);
}
function text(el, v) {
  var apply = function () { el.textContent = str(v); };
  apply();
  if (bound(v)) updaters.push(apply);
}

function runActions(list) {
  if (frozen || disposed) return;
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    if (a.set) { if (KEY.test(a.set.key) && a.set.key in state) state[a.set.key] = a.set.value; }
    else if (a.inc) {
      var k = a.inc.key;
      if (k in state && typeof state[k] === 'number') {
        var v = state[k] + num(a.inc.by);
        if (finite(a.inc.min)) v = Math.max(a.inc.min, v);
        if (finite(a.inc.max)) v = Math.min(a.inc.max, v);
        state[k] = Math.round(v * 1e6) / 1e6;
      }
    }
    else if (typeof a.toggle === 'string') { if (typeof state[a.toggle] === 'boolean') state[a.toggle] = !state[a.toggle]; }
    else if (a.reset === true) { Object.keys(initial).forEach(function (k2) { state[k2] = initial[k2]; }); }
    else if (a.emit) {
      var data = {};
      Object.keys(a.emit.data).forEach(function (dk) {
        var dv = a.emit.data[dk];
        data[dk] = dv && typeof dv === 'object' ? state[dv.$state] : dv;
      });
      agora.emit(a.emit.op, data);
    }
  }
  refresh();
}
function refresh() { for (var i = 0; i < updaters.length; i++) updaters[i](); }

function build(n, inSvg) {
  nodeCount += 1;
  var el, t = n.type;
  if (t === 'svg') {
    el = document.createElementNS(SVG, 'svg');
    el.setAttribute('viewBox', n.viewBox.map(Number).join(' '));
    el.setAttribute('role', 'img');
    if (finite(n.height)) el.setAttribute('height', String(n.height));
    if (typeof n.label === 'string') el.setAttribute('aria-label', n.label);
    n.children.forEach(function (c) { var ch = build(c, true); if (ch) el.appendChild(ch); });
  } else if (inSvg && t === 'g') {
    el = document.createElementNS(SVG, 'g');
    common(el, n);
    if (n.transform) {
      var tr = n.transform;
      var applyT = function () {
        var parts = [];
        if (tr.translate) parts.push('translate(' + num(tr.translate[0]) + ' ' + num(tr.translate[1]) + ')');
        if (tr.rotate !== undefined) parts.push('rotate(' + num(tr.rotate) + ')');
        if (tr.scale !== undefined) parts.push('scale(' + num(tr.scale) + ')');
        el.setAttribute('transform', parts.join(' '));
      };
      applyT();
      updaters.push(applyT);
    }
    n.children.forEach(function (c) { var ch = build(c, true); if (ch) el.appendChild(ch); });
  } else if (inSvg && (t === 'rect' || t === 'circle' || t === 'ellipse' || t === 'line')) {
    el = document.createElementNS(SVG, t);
    var attrs = t === 'rect' ? ['x', 'y', 'width', 'height', 'rx'] : t === 'circle' ? ['cx', 'cy', 'r'] : t === 'ellipse' ? ['cx', 'cy', 'rx', 'ry'] : ['x1', 'y1', 'x2', 'y2'];
    attrs.forEach(function (a) { setNum(el, a, n[a]); });
    common(el, n);
  } else if (inSvg && t === 'path') {
    el = document.createElementNS(SVG, 'path');
    if (typeof n.d === 'string' && PATH.test(n.d)) el.setAttribute('d', n.d);
    common(el, n);
  } else if (inSvg && t === 'text') {
    el = document.createElementNS(SVG, 'text');
    setNum(el, 'x', n.x);
    setNum(el, 'y', n.y);
    if (n.anchor === 'start' || n.anchor === 'middle' || n.anchor === 'end') el.setAttribute('text-anchor', n.anchor);
    if (finite(n.size)) el.setAttribute('font-size', String(n.size));
    if (n.mono === true) el.classList.add('mono');
    common(el, n);
    var tn = document.createTextNode('');
    el.insertBefore(tn, el.firstChild);
    text(tn, n.text);
  } else if (!inSvg && t === 'div') {
    el = document.createElement('div');
    el.className = 'd';
    if (n.direction === 'row') el.classList.add('row');
    if (n.wrap === true) el.classList.add('wrap');
    if (n.align) el.classList.add('a-' + n.align);
    if (n.justify) el.classList.add('j-' + n.justify);
    if (n.boxed === true) el.classList.add('boxed');
    if (n.tone && TONES[n.tone] === 1) el.classList.add('c-' + n.tone);
    if (finite(n.gap)) el.style.gap = Math.max(0, Math.min(48, n.gap)) + 'px';
    if (finite(n.padding)) el.style.padding = Math.max(0, Math.min(48, n.padding)) + 'px';
    if (typeof n.label === 'string') { el.setAttribute('role', 'group'); el.setAttribute('aria-label', n.label); }
    n.children.forEach(function (c) { var ch = build(c, false); if (ch) el.appendChild(ch); });
  } else if (!inSvg && t === 'span') {
    el = document.createElement('span');
    el.className = 'sp';
    if (n.tone && TONES[n.tone] === 1) el.classList.add('c-' + n.tone);
    if (n.weight === 'medium' || n.weight === 'semibold') el.classList.add('w-' + n.weight);
    if (n.size === 'sm' || n.size === 'md' || n.size === 'lg') el.classList.add('z-' + n.size);
    if (n.mono === true) el.classList.add('mono');
    text(el, n.text);
  } else if (!inSvg && t === 'button') {
    el = document.createElement('button');
    el.type = 'button';
    if (n.variant === 'primary' || n.variant === 'ghost') el.classList.add(n.variant);
    el.textContent = String(n.text);
    el.addEventListener('click', function () { runActions(n.actions); });
    var applyD = function () { el.disabled = frozen || (n.disabledWhen ? test(n.disabledWhen) : false); };
    applyD();
    updaters.push(applyD);
  } else if (!inSvg && t === 'range') {
    el = document.createElement('label');
    el.className = 'rg';
    var head = document.createElement('span');
    var name = document.createElement('span');
    name.textContent = String(n.text);
    var out = document.createElement('output');
    head.appendChild(name);
    head.appendChild(out);
    var input = document.createElement('input');
    input.type = 'range';
    input.min = String(n.min);
    input.max = String(n.max);
    input.step = String(n.step);
    var key = n.bind;
    var applyR = function () {
      var v = Number(state[key]);
      if (String(v) !== input.value) input.value = String(v);
      out.textContent = String(Math.round(v * 1000) / 1000);
      input.disabled = frozen;
    };
    input.addEventListener('input', function () {
      if (frozen) return;
      var v = Math.max(n.min, Math.min(n.max, Number(input.value)));
      if (isFinite(v)) { state[key] = v; refresh(); }
    });
    input.addEventListener('change', function () {
      if (frozen || typeof n.emit !== 'string') return;
      var d = {};
      d[key] = state[key];
      agora.emit(n.emit, d);
    });
    el.appendChild(head);
    el.appendChild(input);
    applyR();
    updaters.push(applyR);
  } else {
    return null;
  }
  if (typeof n.id === 'string') el.setAttribute('data-id', n.id);
  visibility(el, n);
  return el;
}

var agora = Object.freeze({
  emit: function (op, data) {
    if (frozen || disposed || !port) return false;
    if (typeof op !== 'string' || !OP.test(op) || op === 'pass') return false;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    var clean = {}, keys = Object.keys(data);
    if (keys.length > 16) return false;
    for (var i = 0; i < keys.length; i++) {
      var v = data[keys[i]];
      if (!KEY.test(keys[i])) return false;
      if (!(finite(v) || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 200))) return false;
      clean[keys[i]] = v;
    }
    var body = { op: op, data: clean };
    if (JSON.stringify(body).length > MAX_ACTION_BYTES) return false;
    var now = Date.now();
    sentTimes = sentTimes.filter(function (t) { return now - t < 1000; });
    if (sentTimes.length >= PER_SECOND || sentTotal >= PER_ATTEMPT) return false;
    sentTimes.push(now);
    sentTotal += 1;
    send('action', body);
    return true;
  }
});
try { Object.defineProperty(window, 'agora', { value: agora, writable: false, configurable: false }); } catch (e) { /* already defined */ }

function applyTheme(t) {
  if (!t || typeof t !== 'object' || !finite(t.rev) || t.rev <= themeRev) return;
  themeRev = t.rev;
  var s = document.documentElement.style;
  ['bg', 'card', 'fg', 'muted', 'accent', 'border', 'line', 'sage', 'quiet', 'warm', 'leaf'].forEach(function (k) {
    if (typeof t[k] === 'string' && HEX.test(t[k])) s.setProperty('--' + k, t[k]);
  });
  s.setProperty('color-scheme', t.scheme === 'dark' ? 'dark' : 'light');
  if (t.sansId === 'system') s.setProperty('--sans', 'system-ui,-apple-system,Segoe UI,Arial,sans-serif');
  if (t.monoId === 'system') s.setProperty('--mono', 'ui-monospace,Menlo,Consolas,monospace');
}

function onHost(e) {
  var m = e.data;
  if (!m || typeof m !== 'object' || m.v !== 1 || m.mount !== mount || !finite(m.seq)) return;
  if (m.seq <= inSeq) return;
  inSeq = m.seq;
  if (m.type === 'theme') applyTheme(m.body);
  else if (m.type === 'freeze') { frozen = !!(m.body && m.body.frozen); refresh(); }
  else if (m.type === 'reset') { Object.keys(initial).forEach(function (k) { state[k] = initial[k]; }); sentTotal = 0; refresh(); }
  else if (m.type === 'dispose') { disposed = true; frozen = true; refresh(); try { port.close(); } catch (er) { /* ignore */ } }
}

try {
  applyTheme(boot.theme);
  var tree = build(spec.root, false);
  if (tree) root.appendChild(tree);
} catch (e) {
  root.textContent = '';
}

var channel = new MessageChannel();
port = channel.port1;
port.onmessage = onHost;
window.parent.postMessage({ type: 'agora:hello', v: 1, mount: mount, challenge: boot.challenge }, boot.parentOrigin || '*', [channel.port2]);
send('ready', { nodes: nodeCount });

window.addEventListener('error', function (e) { fail(e && e.message ? e.message : 'runtime error'); });

var lastH = -1, pending = false;
function measure() {
  pending = false;
  var h = Math.round(Math.max(root.scrollHeight, root.getBoundingClientRect().height));
  h = Math.max(MIN_H, Math.min(MAX_H, h));
  if (Math.abs(h - lastH) < JITTER) return;
  lastH = h;
  send('resize', { height: h });
}
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(function () { if (!pending) { pending = true; requestAnimationFrame(measure); } }).observe(root);
} else {
  requestAnimationFrame(measure);
}
})();`
