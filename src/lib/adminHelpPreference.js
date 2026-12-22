// Per-user, per-browser preference: hide the floating admin help button. Opening the help stays possible with F1,
// from the user menu (OPEN_HELP_EVENT) and automatically for financial risk warnings.
export const OPEN_HELP_EVENT = 'open-admin-help';

export const helpLauncherStorageKey = (userId) => `papuenvios.helpLauncher.${userId || 'anonymous'}`;

export const isHelpLauncherHidden = (userId) => {
  try {
    return localStorage.getItem(helpLauncherStorageKey(userId)) === 'hidden';
  } catch {
    return false; // Storage unavailable (private mode): keep the launcher visible.
  }
};

export const setHelpLauncherHidden = (userId, hidden) => {
  try {
    if (hidden) localStorage.setItem(helpLauncherStorageKey(userId), 'hidden');
    else localStorage.removeItem(helpLauncherStorageKey(userId));
  } catch {
    // Not persisted; the in-memory state still applies for this session.
  }
};
