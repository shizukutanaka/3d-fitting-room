/** Index the preview, not names or seeds: a backup can contain intentional
 *  duplicates. Preserve file order and never silently truncate a selection. */
export function selectedAdditions<T>(
  additions: T[],
  capacity: number,
  selected?: ReadonlySet<number>,
): T[] | null {
  const count = selected?.size ?? additions.length;
  if (!count || count > capacity) return null;
  const items = selected ? additions.filter((_, i) => selected.has(i)) : additions;
  return items.length === count ? items : null;
}
