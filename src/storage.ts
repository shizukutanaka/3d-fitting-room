// Accessing window.localStorage itself can throw (e.g. blocked site data).
// Defer that access until inside the caller's read/write error handling.
export const deviceStorage: Storage = {
  get length() { return localStorage.length; },
  key: index => localStorage.key(index),
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: key => localStorage.removeItem(key),
  clear: () => localStorage.clear(),
};
