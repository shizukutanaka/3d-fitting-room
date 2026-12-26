/** Only recover individual rows inside a recognized, bounded backup. */
export function readBackup<T>(
  text: string,
  format: string,
  field: 'seeds' | 'looks',
  limit: number,
  decode: (row: unknown) => T | null,
) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const rows: unknown = data?.[field];
  if (data?.format !== format || !Array.isArray(rows) || !rows.length || rows.length > limit) return null;
  const items: T[] = [];
  for (const row of rows) {
    const item = decode(row);
    if (item !== null) items.push(item);
  }
  return items.length ? { items, skipped: rows.length - items.length } : null;
}

/** Index the preview, not names or seeds: a backup can contain intentional
 *  duplicates. Preserve file order and never silently truncate a selection. */
export function selectedAdditions<T>(
  additions: T[],
  capacity: number,
  skipped: number,
  selected?: ReadonlySet<number>,
): T[] | null {
  if (skipped && !selected) return null;
  const count = selected?.size ?? additions.length;
  if (!count || count > capacity) return null;
  const items = selected ? additions.filter((_, i) => selected.has(i)) : additions;
  return items.length === count ? items : null;
}
