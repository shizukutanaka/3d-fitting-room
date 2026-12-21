// Share links: the ordinary app URL plus the person/outfit seed in the
// fragment. The fragment is never a server request; copying the link is
// the user's explicit act, same as copying the seed text.

export function buildShareUrl(href: string, seed: string): string {
  const url = new URL(href);
  url.hash = `seed=${encodeURIComponent(seed)}`;
  return url.toString();
}

export function seedFromShareUrl(href: string): string | null {
  try {
    const { hash } = new URL(href);
    if (!hash.startsWith('#seed=')) return null;
    return decodeURIComponent(hash.slice('#seed='.length)) || null;
  } catch {
    // A truncated escape in a pasted link must not block startup.
    return null;
  }
}

/** Read only the fragment of a pasted link. Never navigate to its host. */
export function seedFromInput(input: string): string | null {
  const value = input.trim();
  return /^https?:\/\//i.test(value) ? seedFromShareUrl(value) : value;
}

/** Clipboard access can be absent, throw synchronously, or reject after a prompt. */
export async function copyShareText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
