function view(data) {
    const coll = (n) => data.get(n) ?? data.set(n, new Map()).get(n);
    const matches = (doc, where = {}) => Object.entries(where).every(([k, v]) => doc[k] === v);
    const copy = (v) => structuredClone(v);
    return {
        async get(n, id) { const d = coll(n).get(id); return d ? copy(d) : null; },
        async find(n, where) { return [...coll(n).values()].filter((d) => matches(d, where)).map(copy); },
        async insert(n, doc) {
            if (coll(n).has(doc.id))
                throw new Error(`duplicate ${n}`);
            coll(n).set(doc.id, copy(doc));
        },
        async put(n, doc) { coll(n).set(doc.id, copy(doc)); },
        async updateIf(n, id, where, patch) {
            const d = coll(n).get(id);
            if (!d || !matches(d, where))
                return false;
            coll(n).set(id, { ...d, ...copy(patch) });
            return true;
        },
        async remove(n, id) { coll(n).delete(id); },
    };
}
/** For tests and local experiments only: single process, nothing is persisted. */
export function memoryStore() {
    let data = new Map();
    let queue = Promise.resolve();
    const serial = (fn) => {
        const run = queue.then(fn);
        queue = run.catch(() => { });
        return run;
    };
    const clone = () => new Map([...data].map(([k, v]) => [k, new Map(v)]));
    const direct = new Proxy({}, {
        get: (_, key) => (...args) => serial(() => view(data)[key](...args)),
    });
    return {
        get: (n, id) => direct.get(n, id),
        find: (n, w) => direct.find(n, w),
        insert: (n, d) => direct.insert(n, d),
        put: (n, d) => direct.put(n, d),
        updateIf: (n, i, w, p) => direct.updateIf(n, i, w, p),
        remove: (n, i) => direct.remove(n, i),
        tx: (fn) => serial(async () => {
            const draft = clone();
            const result = await fn(view(draft));
            data = draft;
            return result;
        }),
    };
}
