type Computation = {
  fn: () => void;
  deps: Set<Set<Computation>>;
  cleanups: Array<() => void>;
  owned: Computation[];
  disposed: boolean;
};

let activeComputation: Computation | null = null;
let batchDepth = 0;
const pendingEffects = new Set<Computation>();

function disposeComputation(comp: Computation): void {
  comp.disposed = true;
  pendingEffects.delete(comp);
  cleanupComputation(comp);
}

function cleanupComputation(comp: Computation): void {
  for (const child of comp.owned) {
    disposeComputation(child);
  }
  comp.owned.length = 0;
  for (const cb of comp.cleanups) {
    cb();
  }
  comp.cleanups.length = 0;
  for (const depSet of comp.deps) {
    depSet.delete(comp);
  }
  comp.deps.clear();
}

function runComputation(comp: Computation): void {
  if (comp.disposed) return;
  cleanupComputation(comp);
  const prev = activeComputation;
  activeComputation = comp;
  try {
    comp.fn();
  } finally {
    activeComputation = prev;
  }
}

function scheduleEffect(comp: Computation): void {
  if (comp.disposed) return;
  if (batchDepth > 0) {
    pendingEffects.add(comp);
    return;
  }
  runComputation(comp);
}

export type Accessor<T> = () => T;
export type Setter<T> = (next: T | ((prev: T) => T)) => T;

export function createSignal<T>(initial: T): [Accessor<T>, Setter<T>] {
  let value = initial;
  const subscribers = new Set<Computation>();

  const read: Accessor<T> = () => {
    if (activeComputation) {
      subscribers.add(activeComputation);
      activeComputation.deps.add(subscribers);
    }
    return value;
  };

  const write: Setter<T> = (next) => {
    const resolved =
      typeof next === "function" ? (next as (prev: T) => T)(value) : next;
    if (Object.is(value, resolved)) return value;
    value = resolved;
    const toRun = Array.from(subscribers);
    for (const sub of toRun) {
      scheduleEffect(sub);
    }
    return value;
  };

  return [read, write];
}

export function createEffect(fn: () => void): () => void {
  const comp: Computation = {
    fn,
    deps: new Set(),
    cleanups: [],
    owned: [],
    disposed: false,
  };
  if (activeComputation) {
    activeComputation.owned.push(comp);
  }
  runComputation(comp);
  return () => disposeComputation(comp);
}

export function createMemo<T>(fn: () => T): Accessor<T> {
  const [read, write] = createSignal<T>(undefined as T);
  createEffect(() => {
    write(fn());
  });
  return read;
}

export function onCleanup(cb: () => void): void {
  if (activeComputation) {
    activeComputation.cleanups.push(cb);
  }
}

export function batch<T>(fn: () => T): T {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0 && pendingEffects.size > 0) {
      const queued = Array.from(pendingEffects);
      pendingEffects.clear();
      for (const eff of queued) {
        runComputation(eff);
      }
    }
  }
}

export function untrack<T>(fn: () => T): T {
  const prev = activeComputation;
  activeComputation = null;
  try {
    return fn();
  } finally {
    activeComputation = prev;
  }
}
