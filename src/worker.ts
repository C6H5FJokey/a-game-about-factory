import { H, HZ, Op, W, type Command } from './model';

type Kernel = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  reserve_input(length: number): number;
  output_ptr(): number;
  snapshot_layout(revision: number, phase: number, cached: number): number;
  snapshot_view(...scope: ViewScope): number;
  directory(): number;
  blueprints(): number;
  preview_transports(len: number): number;
  preview_construction_payment(anchor: number, len: number): number;
  reset(): void;
  step(ticks: number): void;
  max_speed(): number;
  content_signature(): number;
  tick_rate(): number;
  world_width(): number;
  world_height(): number;
  command(op: number, a: number, b: number, c: number, len: number): number;
  save(): number;
  restore(len: number): number;
};

type ViewScope = [number, number, number, number, number, number, number, number];
type Message =
  | { type: 'init'; url: string; signature: number; save?: unknown }
  | { type: 'command'; data: Command }
  | { type: 'cancel-handcraft'; token: number }
  | { type: 'speed'; speed: number }
  | { type: 'recycle'; buffer: ArrayBuffer }
  | { type: 'restore'; buffer: ArrayBuffer }
  | { type: 'reset' }
  | { type: 'save' }
  | { type: 'transport-preview'; request: number; words: number[] }
  | { type: 'construction-payment'; request: number; anchor: number; words: number[] }
  | { type: 'view'; scope: ViewScope };

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<Message>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

let kernel: Kernel | undefined;
let speed = 1;
let previous = 0;
let budget = 0;
let scope: ViewScope = [0, 0, W, H, -1, -1, -1, -1];
let layoutKey: Int32Array | undefined;
const buffers: ArrayBuffer[] = [];
const TICK_MS = 1000 / HZ;
const blueprintMutations = new Set<Op>([Op.CaptureBlueprint, Op.RenameBlueprint, Op.DeleteBlueprint]);

function input(words: Int32Array | number[]) {
  if (!kernel) return false;
  const pointer = kernel.reserve_input(words.length);
  if (!pointer) return false;
  new Int32Array(kernel.memory.buffer, pointer, words.length).set(words);
  return true;
}

function copyOutput(length: number, reusable = false) {
  const recycled = reusable ? buffers.pop() : undefined;
  const buffer = recycled?.byteLength === length * 4 ? recycled : new ArrayBuffer(length * 4);
  if (kernel) new Int32Array(buffer).set(new Int32Array(kernel.memory.buffer, kernel.output_ptr(), length));
  return buffer;
}

function publishBlueprints() {
  if (!kernel) return;
  const buffer = copyOutput(kernel.blueprints());
  worker.postMessage({ type: 'blueprints', buffer }, [buffer]);
}

function publishDirectory() {
  if (!kernel) return;
  const buffer = copyOutput(kernel.directory());
  worker.postMessage({ type: 'directory', buffer }, [buffer]);
}

function snapshot(immediate = false) {
  if (!kernel) return;
  const words = kernel.snapshot_layout(layoutKey?.[0] ?? 0, layoutKey?.[1] ?? 0, Number(Boolean(layoutKey)));
  if (words) {
    const buffer = copyOutput(words);
    layoutKey = new Int32Array(buffer, 0, 2).slice();
    worker.postMessage({ type: 'snapshot-layout', buffer }, [buffer]);
  }
  const length = kernel.snapshot_view(...scope);
  const buffer = copyOutput(length, true);
  worker.postMessage({ type: 'snapshot', buffer, immediate }, [buffer]);
}

function restoreSave(buffer: unknown) {
  if (!kernel || !(buffer instanceof ArrayBuffer) || buffer.byteLength % 4 !== 0) return -25;
  const words = new Int32Array(buffer);
  return input(words) ? kernel.restore(words.length) : -25;
}

async function boot(url: string, signature: number, save?: unknown) {
  try {
    const file = await fetch(url);
    if (!file.ok) throw new Error(`Failed to load sim.wasm (${file.status})`);
    const result = await WebAssembly.instantiate(await file.arrayBuffer());
    const loaded = result.instance.exports as Kernel;
    if (
      typeof loaded.content_signature !== 'function' ||
      (loaded.content_signature() >>> 0) !== signature ||
      typeof loaded.tick_rate !== 'function' ||
      loaded.tick_rate() !== HZ ||
      loaded.world_width?.() !== W ||
      loaded.world_height?.() !== H
    ) {
      worker.postMessage({ type: 'error', key: 'ui.sameContentRequired' });
      return;
    }
    kernel = loaded;
    if (save !== undefined) {
      const status = restoreSave(save);
      if (status < 0) worker.postMessage({ type: 'invalid-save', startup: true, status });
    }
    publishDirectory();
    publishBlueprints();
    snapshot(true);
    previous = performance.now();
    setInterval(() => {
      const now = performance.now();
      budget += Math.min(now - previous, 150) * HZ * speed;
      previous = now;
      const ticks = Math.floor(budget / 1000);
      if (!kernel || ticks === 0) return;
      budget -= ticks * 1000;
      kernel.step(ticks);
      snapshot();
    }, TICK_MS);
  } catch (error) {
    worker.postMessage({ type: 'error', message: String(error) });
  }
}

worker.onmessage = event => {
  const message = event.data;
  if (message.type === 'init') {
    void boot(message.url, message.signature, message.save);
    return;
  }
  if (!kernel) return;
  switch (message.type) {
    case 'view':
      scope = message.scope;
      if (speed === 0) snapshot(true);
      return;
    case 'cancel-handcraft':
      kernel.command(Op.CancelHandcraft, message.token, 0, 0, 0);
      return;
    case 'speed': {
      const req = message.speed;
      if ([0, 1, 2, 3, 4].includes(req)) speed = Math.min(req, kernel.max_speed());
      previous = performance.now();
      budget = 0;
      return;
    }
    case 'transport-preview': {
      if (!input(message.words)) return;
      const result = copyOutput(kernel.preview_transports(message.words.length));
      worker.postMessage({ type: 'transport-preview', request: message.request, result }, [result]);
      return;
    }
    case 'construction-payment': {
      if (!input(message.words)) return;
      const result = copyOutput(kernel.preview_construction_payment(message.anchor, message.words.length));
      worker.postMessage({ type: 'construction-payment', request: message.request, result }, [result]);
      return;
    }
    case 'recycle':
      if (buffers.length < 3) buffers.push(message.buffer);
      return;
    case 'command': {
      const { op, a = 0, b = 0, c = 0, words = [] } = message.data;
      const accepted = input(words);
      const status = accepted ? kernel.command(op, a, b, c, words.length) : -1;
      if (status > 0 && blueprintMutations.has(op)) publishBlueprints();
      snapshot(true);
      worker.postMessage({ type: 'command-result', status });
      return;
    }
    case 'save': {
      const buffer = copyOutput(kernel.save());
      worker.postMessage({ type: 'save', buffer }, [buffer]);
      return;
    }
    case 'restore': {
      const status = restoreSave(message.buffer);
      worker.postMessage({ type: status > 0 ? 'restored' : 'invalid-save', status });
      if (status > 0) {
        layoutKey = undefined;
        speed = Math.min(speed, kernel.max_speed());
        publishDirectory();
        publishBlueprints();
        snapshot(true);
      }
      return;
    }
    case 'reset':
      kernel.reset();
      layoutKey = undefined;
      speed = Math.min(speed, kernel.max_speed());
      publishDirectory();
      publishBlueprints();
      snapshot(true);
      return;
  }
};
