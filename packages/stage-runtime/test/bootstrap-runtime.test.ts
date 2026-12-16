import { afterEach, expect, it } from 'vitest'
import { compileStageBootstrap } from '../src/index.ts'
import { partitionScene } from './fixtures.ts'

/** Minimal DOM stand-in: enough surface for the fixed runtime, so its exact CSP-pinned bytes run under test. */
class El {
  children: El[] = []; attrs: Record<string, string> = {}; listeners: Record<string, Array<() => void>> = {}
  classes = new Set<string>(); style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {} as never
  textContent = ''; parentNode: El | null = null; type = ''; value = ''; min = ''; max = ''; step = ''; disabled = false; className = ''
  tag: string
  constructor(tag: string) { this.tag = tag; this.style.setProperty = (k, v) => { (this.style as Record<string, string>)[k] = v } }
  get classList() { const c = this.classes; return { add: (x: string) => c.add(x), toggle: (x: string, on: boolean) => (on ? c.add(x) : c.delete(x)) } }
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  appendChild(c: El) { c.parentNode = this; this.children.push(c); return c }
  insertBefore(c: El) { c.parentNode = this; this.children.unshift(c); return c }
  removeChild(c: El) { this.children = this.children.filter((x) => x !== c) }
  get firstChild(): El | null { return this.children[0] ?? null }
  addEventListener(t: string, f: () => void) { (this.listeners[t] ??= []).push(f) }
  fire(t: string) { for (const f of this.listeners[t] ?? []) f() }
  get scrollHeight() { return 300 }
  getBoundingClientRect() { return { height: 300 } }
  all(): El[] { return [this, ...this.children.flatMap((c) => c.all())] }
}

const g = globalThis as Record<string, unknown>
afterEach(() => {
  delete g.document
  delete g.window
  delete g.requestAnimationFrame
})

it('runs the pinned bootstrap end-to-end: hello + port, render, bindings, bounded emit, theme sync, freeze', async () => {
  const c = compileStageBootstrap(partitionScene(), { challenge: 'ab'.repeat(16), mount: 'm-smoke', nonce: 'AAECAwQFBgcICQoLDA0ODw==' })
  const bootJson = /id="agora-boot">([\s\S]*?)<\/script>/.exec(c.html)![1]!
  const script = /<script>([\s\S]*?)<\/script>/.exec(c.html)![1]!
  const root = new El('main')
  const bootEl = new El('script'); bootEl.textContent = bootJson; bootEl.parentNode = new El('body')
  const docStyle: Record<string, string> = {}
  const hellos: Array<{ data: unknown; origin: string; ports: MessagePort[] }> = []
  g.document = {
    getElementById: (id: string) => (id === 'agora-root' ? root : bootEl),
    createElement: (t: string) => new El(t), createElementNS: (_: string, t: string) => new El(t),
    createTextNode: (t: string) => { const e = new El('#text'); e.textContent = t; return e },
    documentElement: { style: { setProperty: (k: string, v: string) => (docStyle[k] = v) } },
  }
  g.window = { parent: { postMessage: (data: unknown, origin: string, ports: MessagePort[]) => hellos.push({ data, origin, ports }) }, addEventListener: () => {} }
  g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0)
  new Function(script)()
  expect(hellos).toHaveLength(1)
  expect(hellos[0]!.data).toEqual({ type: 'agora:hello', v: 1, mount: 'm-smoke', challenge: 'ab'.repeat(16) })
  const port = hellos[0]!.ports[0]!
  const got: Array<{ type: string; seq: number; body: unknown }> = []
  port.onmessage = (e) => got.push(e.data)
  // Port delivery is asynchronous; poll for the expected traffic instead of racing a fixed sleep under load.
  await expect.poll(() => got.some((m) => m.type === 'resize')).toBe(true)
  expect(got[0]).toMatchObject({ type: 'ready', seq: 1, body: { nodes: 17 } })
  expect(got.find((m) => m.type === 'resize')?.body).toEqual({ height: 300 })
  const nodes = root.all()
  const buttons = nodes.filter((n) => n.tag === 'button')
  const line = nodes.find((n) => n.tag === 'line')!
  expect(line.attrs.x1).toBe(String(2 * 95 + 12))
  const range = nodes.find((n) => n.tag === 'input')!
  range.value = '3'; range.fire('input'); range.fire('change')
  expect(line.attrs.x1).toBe(String(3 * 95 + 12))
  buttons[1]!.fire('click')
  await expect.poll(() => got.filter((m) => m.type === 'action').length).toBe(2)
  const actions = got.filter((m) => m.type === 'action').map((m) => m.body)
  expect(actions).toEqual([{ op: 'partition', data: { split: 3 } }, { op: 'partition', data: { left: 3, total: 5 } }])
  const agora = (g.window as Record<string, unknown>).agora as { emit: (op: string, d: unknown) => boolean }
  expect(Object.isFrozen(agora)).toBe(true)
  expect(agora.emit('pass', {})).toBe(false)
  expect(agora.emit('x', { nested: { a: 1 } })).toBe(false)
  expect(agora.emit('probe', { n: 1 })).toBe(true)
  port.postMessage({ v: 1, mount: 'm-smoke', seq: 1, type: 'theme', body: { rev: 5, accent: '#ff0000', bg: 'url(x)' } })
  port.postMessage({ v: 1, mount: 'm-smoke', seq: 2, type: 'freeze', body: { frozen: true } })
  await expect.poll(() => docStyle['--accent']).toBe('#ff0000')
  expect(docStyle['--bg']).toBe('#f6f4ed')
  // The frozen button must not emit; give any stray message time to arrive before counting.
  await expect.poll(() => buttons[1]!.disabled).toBe(true)
  await expect.poll(() => got.filter((m) => m.type === 'action').length).toBe(3)
  buttons[1]!.fire('click')
  await new Promise((r) => setTimeout(r, 20))
  expect(got.filter((m) => m.type === 'action')).toHaveLength(3)
  expect(agora.emit('probe', { n: 2 })).toBe(false)
  expect(buttons[1]!.disabled).toBe(true)
  port.close()
})
