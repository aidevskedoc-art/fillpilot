// "Remember me on this PC" on the sign-in screen: the username and password
// kept in this Chrome profile (chrome.storage.local), so the sign-in screen
// comes up filled in. Only when the person ticks it; unticking forgets them.
// Chrome's own password manager does not offer to save sign-ins on extension
// pages, hence this. It is plain storage inside the Windows user's Chrome
// profile — fine for a PC one person signs in to, not for a shared login.

const KEY = 'fillpilot.savedSignIn';

export interface SavedSignIn {
  username: string;
  password: string;
}

export const savedSignIn = {
  async load(): Promise<SavedSignIn | null> {
    try {
      const value = (await chrome.storage.local.get(KEY))[KEY] as Partial<SavedSignIn> | undefined;
      return value && typeof value.username === 'string' && typeof value.password === 'string'
        ? { username: value.username, password: value.password }
        : null;
    } catch {
      return null;
    }
  },

  async save(signIn: SavedSignIn): Promise<void> {
    await chrome.storage.local.set({ [KEY]: signIn }).catch(() => undefined);
  },

  async forget(): Promise<void> {
    await chrome.storage.local.remove(KEY).catch(() => undefined);
  },
};
