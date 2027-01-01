/* —————————————————————————————————————
 * Notification Manager Utility
 * Enterprise-grade state synchronization, persistence, throttling,
 * and filtering for the MyCoinwise Notification & Alert Center.
 * ————————————————————————————————————— */

const STORAGE_KEYS = {
  READ: 'mcw_read_notifications',
  ARCHIVED: 'mcw_dismissed_alerts', // kept for backwards compatibility with legacy dismissed alerts
  PINNED: 'mcw_pinned_notifications',
  MODE: 'mcw_notification_mode',
  CUSTOM_HISTORY: 'mcw_custom_notifications_v1',
};

// ── In-memory sets initialized lazily from localStorage ──
let readSet = null;
let archivedSet = null;
let pinnedSet = null;
let currentMode = null;
let currentScope = 'anonymous';
let remoteSyncHandler = null;
const listeners = new Set();

const isClient = typeof window !== 'undefined' && typeof localStorage !== 'undefined';

function safeGetItem(key, fallback = null) {
  if (!isClient) return fallback;
  try {
    return localStorage.getItem(key);
  } catch (e) {
    console.warn(`[NotificationManager] Failed to read ${key}`, e);
    return fallback;
  }
}

function safeSetItem(key, value) {
  if (!isClient) return;
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.warn(`[NotificationManager] Failed to persist ${key}`, e);
  }
}

function scopedKey(key) {
  return `${key}:${currentScope}`;
}

function readIds(key) {
  const raw = safeGetItem(scopedKey(key));
  if (!raw) return new Set();
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) return new Set();
  return new Set(parsed.filter((id) => typeof id === 'string' && id.length > 0).slice(-500));
}

function persistSet(key, set) {
  // Bound browser storage for long-lived accounts while retaining recent state.
  while (set.size > 500) set.delete(set.values().next().value);
  safeSetItem(scopedKey(key), JSON.stringify([...set]));
}

function initSets() {
  if (readSet && archivedSet && pinnedSet) return;

  try {
    readSet = readIds(STORAGE_KEYS.READ);
  } catch {
    readSet = new Set();
  }

  try {
    archivedSet = readIds(STORAGE_KEYS.ARCHIVED);
  } catch {
    archivedSet = new Set();
  }

  try {
    pinnedSet = readIds(STORAGE_KEYS.PINNED);
  } catch {
    pinnedSet = new Set();
  }

  currentMode = safeGetItem(scopedKey(STORAGE_KEYS.MODE), 'normal');
  if (!['normal', 'priority', 'silent'].includes(currentMode)) {
    currentMode = 'normal';
  }
}

// ── Broadcast change to local listeners & other windows ──
function notifyChange() {
  const snapshot = {
    readCount: readSet?.size || 0,
    archivedCount: archivedSet?.size || 0,
    pinnedCount: pinnedSet?.size || 0,
    mode: currentMode,
  };

  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch (err) {
      console.error('[NotificationManager] Listener error', err);
    }
  });

  if (isClient) {
    window.dispatchEvent(new CustomEvent('mcw-notifications-updated', { detail: snapshot }));
  }
  if (typeof remoteSyncHandler === 'function' && currentScope && currentScope !== 'anonymous') {
    try {
      remoteSyncHandler({
        read_ids: Array.from(readSet || []),
        pinned_ids: Array.from(pinnedSet || []),
        archived_ids: Array.from(archivedSet || []),
      });
    } catch { /* best-effort remote sync */ }
  }
}

// Listen for storage events from other tabs
if (isClient) {
  window.addEventListener('storage', (e) => {
    if (Object.values(STORAGE_KEYS).some((key) => scopedKey(key) === e.key)) {
      readSet = null;
      archivedSet = null;
      pinnedSet = null;
      initSets();
      notifyChange();
    }
  });
}

export const notificationManager = {
  /** Scope local notification state to the authenticated account. */
  setUserScope(userId) {
    const nextScope = String(userId || 'anonymous').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || 'anonymous';
    if (nextScope === currentScope) return;
    currentScope = nextScope;
    readSet = null;
    archivedSet = null;
    pinnedSet = null;
    currentMode = null;
    initSets();
    notifyChange();
  },

  /** Subscribe to notification state changes */
  subscribe(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  },

  /** Get snapshot of read IDs */
  getReadIds() {
    initSets();
    return new Set(readSet);
  },

  /** Check if a notification is read */
  isRead(id) {
    if (!id) return false;
    initSets();
    return readSet.has(String(id));
  },

  /** Mark single notification as read */
  markAsRead(id) {
    if (!id) return;
    initSets();
    const str = String(id);
    if (!readSet.has(str)) {
      readSet.add(str);
      persistSet(STORAGE_KEYS.READ, readSet);
      notifyChange();
    }
  },

  /** Mark single notification as unread */
  markAsUnread(id) {
    if (!id) return;
    initSets();
    const str = String(id);
    if (readSet.has(str)) {
      readSet.delete(str);
      persistSet(STORAGE_KEYS.READ, readSet);
      notifyChange();
    }
  },

  /** Mark list of notification IDs as read */
  markAllAsRead(ids = []) {
    initSets();
    let changed = false;
    ids.forEach((id) => {
      if (id && !readSet.has(String(id))) {
        readSet.add(String(id));
        changed = true;
      }
    });
    if (changed) {
      persistSet(STORAGE_KEYS.READ, readSet);
      notifyChange();
    }
  },

  /** Get snapshot of archived/dismissed IDs */
  getArchivedIds() {
    initSets();
    return new Set(archivedSet);
  },

  /** Check if a notification is archived */
  isArchived(id) {
    if (!id) return false;
    initSets();
    return archivedSet.has(String(id));
  },

  /** Archive / Dismiss a notification */
  archive(id) {
    if (!id) return;
    initSets();
    const str = String(id);
    if (!archivedSet.has(str)) {
      archivedSet.add(str);
      // Automatically mark as read on archive
      readSet.add(str);
      persistSet(STORAGE_KEYS.ARCHIVED, archivedSet);
      persistSet(STORAGE_KEYS.READ, readSet);
      notifyChange();
    }
  },

  /** Unarchive / Restore a notification */
  unarchive(id) {
    if (!id) return;
    initSets();
    const str = String(id);
    if (archivedSet.has(str)) {
      archivedSet.delete(str);
      persistSet(STORAGE_KEYS.ARCHIVED, archivedSet);
      notifyChange();
    }
  },

  /** Archive all active IDs */
  archiveAll(ids = []) {
    initSets();
    let changed = false;
    ids.forEach((id) => {
      if (id) {
        const str = String(id);
        if (!archivedSet.has(str)) {
          archivedSet.add(str);
          readSet.add(str);
          changed = true;
        }
      }
    });
    if (changed) {
      persistSet(STORAGE_KEYS.ARCHIVED, archivedSet);
      persistSet(STORAGE_KEYS.READ, readSet);
      notifyChange();
    }
  },

  /** Permanently clear all history */
  clearAllHistory() {
    initSets();
    for (const id of archivedSet) {
      readSet.delete(id);
      pinnedSet.delete(id);
    }
    archivedSet.clear();
    persistSet(STORAGE_KEYS.ARCHIVED, archivedSet);
    persistSet(STORAGE_KEYS.READ, readSet);
    persistSet(STORAGE_KEYS.PINNED, pinnedSet);
    notifyChange();
  },

  /** Check if pinned */
  isPinned(id) {
    if (!id) return false;
    initSets();
    return pinnedSet.has(String(id));
  },

  /** Get a copy of pinned IDs. */
  getPinnedIds() {
    initSets();
    return new Set(pinnedSet);
  },

  /** Toggle pin status */
  togglePin(id) {
    if (!id) return false;
    initSets();
    const str = String(id);
    const nextPinned = !pinnedSet.has(str);
    if (nextPinned) {
      pinnedSet.add(str);
    } else {
      pinnedSet.delete(str);
    }
    persistSet(STORAGE_KEYS.PINNED, pinnedSet);
    notifyChange();
    return nextPinned;
  },

  /** Get Notification delivery mode ('normal' | 'priority' | 'silent') */
  getMode() {
    initSets();
    return currentMode || 'normal';
  },

  /** Set delivery mode */
  setMode(mode) {
    if (!['normal', 'priority', 'silent'].includes(mode)) return;
    initSets();
    currentMode = mode;
    safeSetItem(scopedKey(STORAGE_KEYS.MODE), mode);
    notifyChange();
  },

  /** Check if current time falls within Quiet Hours */
  isInQuietHours(userPrefs) {
    if (!userPrefs?.quietHoursEnabled) return false;
    const start = userPrefs.quietHoursStart || '22:00';
    const end = userPrefs.quietHoursEnd || '08:00';

    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();

    const [sH, sM] = start.split(':').map(Number);
    const [eH, eM] = end.split(':').map(Number);
    const startMins = (sH || 0) * 60 + (sM || 0);
    const endMins = (eH || 0) * 60 + (eM || 0);

    if (startMins <= endMins) {
      return currentMins >= startMins && currentMins <= endMins;
    }
    // Overnight span (e.g. 22:00 to 08:00)
    return currentMins >= startMins || currentMins <= endMins;
  },

  /** Register a MongoDB remote sync callback for cross-device state persistence */
  setRemoteSyncHandler(fn) {
    remoteSyncHandler = typeof fn === 'function' ? fn : null;
  },

  /** Export current notification IDs for MongoDB persistence/migration */
  exportState() {
    initSets();
    return {
      read_ids: Array.from(readSet || []),
      pinned_ids: Array.from(pinnedSet || []),
      archived_ids: Array.from(archivedSet || []),
    };
  },

  /** Hydrate state from MongoDB without triggering a redundant write-back */
  hydrateFromRemote(remoteState) {
    if (!remoteState || typeof remoteState !== 'object') return;
    initSets();
    const prevHandler = remoteSyncHandler;
    remoteSyncHandler = null;
    try {
      if (Array.isArray(remoteState.read_ids)) {
        remoteState.read_ids.forEach((id) => { if (typeof id === 'string' && id) readSet.add(id); });
        persistSet(STORAGE_KEYS.READ, readSet);
      }
      if (Array.isArray(remoteState.pinned_ids)) {
        remoteState.pinned_ids.forEach((id) => { if (typeof id === 'string' && id) pinnedSet.add(id); });
        persistSet(STORAGE_KEYS.PINNED, pinnedSet);
      }
      if (Array.isArray(remoteState.archived_ids)) {
        remoteState.archived_ids.forEach((id) => { if (typeof id === 'string' && id) archivedSet.add(id); });
        persistSet(STORAGE_KEYS.ARCHIVED, archivedSet);
      }
      notifyChange();
    } finally {
      remoteSyncHandler = prevHandler;
    }
  },

  /** Human-readable relative time */
  formatRelativeTime(timestamp) {
    if (!timestamp) return 'Recently';
    const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
    if (Number.isNaN(date.getTime())) return 'Recently';

    const diffMs = Date.now() - date.getTime();
    if (diffMs < 0) return 'Just now';
    const diffSecs = Math.floor(diffMs / 1000);
    const diffMins = Math.floor(diffSecs / 60);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffSecs < 60) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;

    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  },
};
