/** Inside an open readwrite transaction: adds the rows whose key is not stored yet. Never overwrites. Returns a counter. */
export function putMissingIn(s: IDBObjectStore, rows: unknown[], keyField: string): { added: number } {
  const out = { added: 0 };
  const req = s.getAllKeys();
  req.onsuccess = () => {
    const have = new Set<IDBValidKey>(req.result);
    for (const r of rows) {
      if (!have.has((r as Record<string, IDBValidKey>)[keyField])) {
        s.put(r);
        out.added++;
      }
    }
  };
  return out;
}
