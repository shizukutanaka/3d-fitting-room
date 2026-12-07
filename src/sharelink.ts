// Share links: the ordinary app URL plus the person/outfit seed in the
// fragment. The fragment is never a server request; copying the link is
// the user's explicit act, same as copying the seed text.

export function buildShareUrl(href: string, seed: string): string {
  const url = new URL(href);
  url.hash = `seed=${encodeURIComponent(seed)}`;
  return url.toString();
}

export function seedFromShareUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!url.hash.startsWith('#seed=')) return null;
  const seed = decodeURIComponent(url.hash.slice('#seed='.length));
  return seed || null;
}
