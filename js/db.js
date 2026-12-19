const DB_NAME = "mirror-db";
const DB_VERSION = 1;
const STORE_NAME = "sessions";

let dbPromise = null;

/**
 * Open (or reuse) the IndexedDB connection for mirror-db.
 * @returns {Promise<IDBDatabase>}
 */
export function openDB() {
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      dbPromise = null;
      reject(new Error("IndexedDB is not supported in this browser."));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      let store;

      if (!db.objectStoreNames.contains(STORE_NAME)) {
        store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
      } else {
        store = event.target.transaction.objectStore(STORE_NAME);
      }

      if (!store.indexNames.contains("date")) {
        store.createIndex("date", "date", { unique: false });
      }
      if (!store.indexNames.contains("status")) {
        store.createIndex("status", "status", { unique: false });
      }
    };

    request.onsuccess = (event) => {
      const db = event.target.result;

      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };

      db.onclose = () => {
        dbPromise = null;
      };

      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error("Failed to open IndexedDB."));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error("IndexedDB open was blocked by another tab."));
    };
  });

  return dbPromise;
}

/**
 * Create a valid empty session object matching schemaVersion 1.
 * @param {string} date - "YYYY-MM-DD"
 * @param {"vi"|"en"} [lang="vi"]
 * @returns {object}
 */
export function createEmptySession(date, lang = "vi") {
  return {
    id: `${date}-1`,
    schemaVersion: 1,
    date,
    status: "draft",
    skippedLayer3: false,
    lang: lang === "en" ? "en" : "vi",
    currentLayer: "fact",
    emotions: [],
    messages: [],
    updatedAt: Date.now(),
  };
}

/**
 * Save (insert or update) a session. Always updates updatedAt = Date.now().
 * @param {object} session
 * @returns {Promise<object>}
 */
export async function saveSession(session) {
  if (!session || typeof session !== "object" || !session.id) {
    throw new Error("saveSession requires a session object with a valid id.");
  }

  const db = await openDB();
  const record = {
    ...session,
    updatedAt: Date.now(),
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    store.put(record);

    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error("Failed to save session."));
    tx.onabort = () => reject(tx.error || new Error("Save session transaction aborted."));
  });
}

/**
 * Get a single session by its id. Returns null if not found.
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function getSession(id) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(id);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error("Failed to get session."));
    tx.onerror = () => reject(tx.error || new Error("Get session transaction failed."));
  });
}

/**
 * Get all sessions for a specific journal date ("YYYY-MM-DD").
 * @param {string} date
 * @returns {Promise<object[]>}
 */
export async function getSessionsByDate(date) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const index = store.index("date");
    const request = index.getAll(date);

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error("Failed to get sessions by date."));
    tx.onerror = () => reject(tx.error || new Error("Get sessions by date transaction failed."));
  });
}

/**
 * Get all stored sessions.
 * @returns {Promise<object[]>}
 */
export async function getAllSessions() {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error("Failed to get all sessions."));
    tx.onerror = () => reject(tx.error || new Error("Get all sessions transaction failed."));
  });
}

/**
 * Get all sessions with status === "draft".
 * @returns {Promise<object[]>}
 */
export async function getDraftSessions() {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const index = store.index("status");
    const request = index.getAll("draft");

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error("Failed to get draft sessions."));
    tx.onerror = () => reject(tx.error || new Error("Get draft sessions transaction failed."));
  });
}

/**
 * Delete a session by id.
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function deleteSession(id) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    store.delete(id);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Failed to delete session."));
    tx.onabort = () => reject(tx.error || new Error("Delete session transaction aborted."));
  });
}

/**
 * Remove all sessions from the store.
 * @returns {Promise<void>}
 */
export async function clearAll() {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    store.clear();

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Failed to clear sessions."));
    tx.onabort = () => reject(tx.error || new Error("Clear sessions transaction aborted."));
  });
}

/**
 * Merge an array of sessions by id. Newer updatedAt wins; original updatedAt is preserved.
 * @param {object[]} sessionsArray
 * @returns {Promise<{imported: number, skipped: number, total: number}>}
 */
export async function importSessions(sessionsArray) {
  if (!Array.isArray(sessionsArray)) {
    throw new TypeError("importSessions expects an array of sessions.");
  }

  // Deduplicate incoming array by id, keeping the entry with the newest updatedAt.
  const incomingById = new Map();
  let invalidCount = 0;

  for (const item of sessionsArray) {
    if (!item || typeof item !== "object" || !item.id) {
      invalidCount += 1;
      continue;
    }
    const prev = incomingById.get(item.id);
    if (!prev || (Number(item.updatedAt) || 0) > (Number(prev.updatedAt) || 0)) {
      incomingById.set(item.id, item);
    }
  }

  if (incomingById.size === 0) {
    return { imported: 0, skipped: invalidCount, total: sessionsArray.length };
  }

  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    let imported = 0;
    let skipped = invalidCount;

    for (const incoming of incomingById.values()) {
      const getReq = store.get(incoming.id);

      getReq.onsuccess = () => {
        const existing = getReq.result;
        const incomingTime = Number(incoming.updatedAt) || 0;
        const existingTime = existing ? Number(existing.updatedAt) || 0 : -1;

        if (!existing || incomingTime > existingTime) {
          store.put(incoming);
          imported += 1;
        } else {
          skipped += 1;
        }
      };

      getReq.onerror = () => {
        tx.abort();
      };
    }

    tx.oncomplete = () => resolve({ imported, skipped, total: sessionsArray.length });
    tx.onerror = () => reject(tx.error || new Error("Failed to import sessions."));
    tx.onabort = () => reject(tx.error || new Error("Import sessions transaction aborted."));
  });
}