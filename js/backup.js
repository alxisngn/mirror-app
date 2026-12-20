import { clearAll, getAllSessions, importSessions } from "./db.js";
import { addDays, formatDateForDisplay, getJournalDate } from "./dateutil.js";
import { getLang, setLang, t } from "./i18n.js";
import {
  isPinEnabled,
  startChangePinFlow,
  startDisablePinFlow,
  startEnablePinFlow,
} from "./lock.js";

const LAST_BACKUP_KEY = "mirror_last_backup_at";
const BACKUP_DISMISS_KEY = "mirror_backup_remind_dismissed_at";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const REMINDER_INTERVAL_DAYS = 14;
const FIRST_REMINDER_SESSION_AGE_DAYS = 3;
const DISMISS_DURATION_DAYS = 3;

export function getLastBackupAt() {
  try {
    const raw = localStorage.getItem(LAST_BACKUP_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch (err) {
    console.error("[backup] Could not read lastBackupAt:", err);
    return null;
  }
}

export function setLastBackupAt(timestamp = Date.now()) {
  try {
    localStorage.setItem(LAST_BACKUP_KEY, String(timestamp));
    localStorage.removeItem(BACKUP_DISMISS_KEY);
  } catch (err) {
    console.error("[backup] Could not save lastBackupAt:", err);
  }
}

function getBackupDismissedAt() {
  try {
    const raw = localStorage.getItem(BACKUP_DISMISS_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch (err) {
    console.error("[backup] Could not read backup dismissal timestamp:", err);
    return null;
  }
}

export function dismissBackupReminder(timestamp = Date.now()) {
  try {
    localStorage.setItem(BACKUP_DISMISS_KEY, String(timestamp));
  } catch (err) {
    console.error("[backup] Could not save backup dismissal timestamp:", err);
  }
}

/**
 * Determine whether the backup reminder banner should be shown on the chat screen.
 * - Hidden if dismissed within the last 3 days.
 * - Shown if lastBackupAt is missing AND there is at least 1 session older than 3 days.
 * - Shown if lastBackupAt is older than 14 days.
 * @param {object[]} sessions
 * @param {string} [todayDate]
 * @returns {{ show: boolean, reason: "never" | "stale" | null }}
 */
export function shouldShowBackupReminder(sessions, todayDate = getJournalDate()) {
  const now = Date.now();
  const dismissedAt = getBackupDismissedAt();

  if (dismissedAt && now - dismissedAt < DISMISS_DURATION_DAYS * MS_PER_DAY) {
    return { show: false, reason: null };
  }

  const lastBackupAt = getLastBackupAt();

  if (!lastBackupAt) {
    if (!Array.isArray(sessions) || sessions.length === 0) {
      return { show: false, reason: null };
    }

    const cutoffDate = addDays(todayDate, -FIRST_REMINDER_SESSION_AGE_DAYS);
    const hasOldSession = sessions.some(
      (item) =>
        item &&
        typeof item.date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(item.date) &&
        item.date <= cutoffDate
    );

    return hasOldSession
      ? { show: true, reason: "never" }
      : { show: false, reason: null };
  }

  if (now - lastBackupAt > REMINDER_INTERVAL_DAYS * MS_PER_DAY) {
    return { show: true, reason: "stale" };
  }

  return { show: false, reason: null };
}

function isValidSessionEntry(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return false;
  }
  if (typeof item.id !== "string" || item.id.trim().length === 0) {
    return false;
  }
  if (typeof item.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
    return false;
  }
  if (item.status !== "draft" && item.status !== "completed") {
    return false;
  }
  if (!Array.isArray(item.messages)) {
    return false;
  }
  return true;
}

/**
 * Validate parsed JSON backup payload.
 * @param {unknown} data
 * @returns {{ valid: boolean, sessions?: object[], count?: number, minDate?: string|null, maxDate?: string|null }}
 */
export function validateBackupPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { valid: false };
  }
  if (data.app !== "mirror") {
    return { valid: false };
  }
  if (!Array.isArray(data.sessions)) {
    return { valid: false };
  }

  let minDate = null;
  let maxDate = null;

  for (const item of data.sessions) {
    if (!isValidSessionEntry(item)) {
      return { valid: false };
    }
    if (minDate === null || item.date < minDate) {
      minDate = item.date;
    }
    if (maxDate === null || item.date > maxDate) {
      maxDate = item.date;
    }
  }

  return {
    valid: true,
    sessions: data.sessions,
    count: data.sessions.length,
    minDate,
    maxDate,
  };
}

function triggerFallbackDownload(jsonText, filename) {
  const blob = new Blob([jsonText], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * Export all IndexedDB sessions as a JSON backup file.
 * Uses Web Share API with a File when supported (iOS Save to Files / iCloud Drive),
 * falling back to a normal download link otherwise.
 * @returns {Promise<{ status: "shared" | "downloaded" | "cancelled", filename?: string }>}
 */
export async function exportBackupData() {
  const sessions = await getAllSessions();
  const payload = {
    app: "mirror",
    schemaVersion: 1,
    exportedAt: Date.now(),
    sessions,
  };

  const jsonText = JSON.stringify(payload, null, 2);
  const filename = `mirror-backup-${getJournalDate()}.json`;

  if (
    typeof File === "function" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  ) {
    const file = new File([jsonText], filename, { type: "application/json" });
    let canShareFiles = false;

    try {
      canShareFiles = navigator.canShare({ files: [file] });
    } catch (err) {
      console.error("[backup] navigator.canShare check failed:", err);
      canShareFiles = false;
    }

    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: filename,
        });
        setLastBackupAt(Date.now());
        return { status: "shared", filename };
      } catch (err) {
        if (err && err.name === "AbortError") {
          return { status: "cancelled" };
        }
        console.error("[backup] Web Share failed, falling back to download:", err);
      }
    }
  }

  triggerFallbackDownload(jsonText, filename);
  setLastBackupAt(Date.now());
  return { status: "downloaded", filename };
}

function formatLastBackupDisplay(timestamp, lang) {
  if (!timestamp) {
    return t("ui.settings.lastBackupNever");
  }
  try {
    return new Intl.DateTimeFormat(lang === "en" ? "en-US" : "vi-VN", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(timestamp));
  } catch (err) {
    console.error("[backup] Failed to format lastBackupAt:", err);
    return formatDateForDisplay(getJournalDate(new Date(timestamp)), lang);
  }
}

export function mountSettings(container, { showToast, onLangChange }) {
  let destroyed = false;
  let isBusy = false;
  let pendingImport = null;

  container.replaceChildren();

  const screenEl = document.createElement("section");
  screenEl.className = "settings-screen";

  const headingEl = document.createElement("h1");
  headingEl.className = "settings-title";
  headingEl.textContent = t("ui.settings.title");

  /* 1. Language Section */
  const langCardEl = document.createElement("div");
  langCardEl.className = "settings-card";

  const langSectionTitleEl = document.createElement("h2");
  langSectionTitleEl.className = "settings-section-title";
  langSectionTitleEl.textContent = t("ui.settings.language");

  const langControlEl = document.createElement("div");
  langControlEl.className = "segmented-control";
  langControlEl.setAttribute("role", "group");
  langControlEl.setAttribute("aria-label", t("ui.settings.language"));

  const langViBtn = document.createElement("button");
  langViBtn.type = "button";
  langViBtn.className = "segmented-btn";
  langViBtn.textContent = t("ui.settings.langVi");

  const langEnBtn = document.createElement("button");
  langEnBtn.type = "button";
  langEnBtn.className = "segmented-btn";
  langEnBtn.textContent = t("ui.settings.langEn");

  langControlEl.append(langViBtn, langEnBtn);
  langCardEl.append(langSectionTitleEl, langControlEl);

  /* 2. Backup & Restore Section */
  const backupCardEl = document.createElement("div");
  backupCardEl.className = "settings-card";

  const backupTitleEl = document.createElement("h2");
  backupTitleEl.className = "settings-section-title";
  backupTitleEl.textContent = t("ui.settings.backupSection");

  const lastBackupRowEl = document.createElement("div");
  lastBackupRowEl.className = "settings-meta-row";

  const lastBackupLabelEl = document.createElement("span");
  lastBackupLabelEl.className = "settings-meta-label";
  lastBackupLabelEl.textContent = t("ui.settings.lastBackup");

  const lastBackupValueEl = document.createElement("span");
  lastBackupValueEl.className = "settings-meta-value";

  lastBackupRowEl.append(lastBackupLabelEl, lastBackupValueEl);

  const backupActionsEl = document.createElement("div");
  backupActionsEl.className = "settings-actions";

  const exportBtn = document.createElement("button");
  exportBtn.type = "button";
  exportBtn.className = "btn btn-primary settings-action-btn";
  exportBtn.textContent = t("ui.settings.exportData");

  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.className = "btn btn-ghost settings-action-btn";
  importBtn.textContent = t("ui.settings.importData");

  const fileInputEl = document.createElement("input");
  fileInputEl.type = "file";
  fileInputEl.accept = ".json,application/json";
  fileInputEl.hidden = true;

  backupActionsEl.append(exportBtn, importBtn, fileInputEl);

  /* Import Preview Box */
  const importPreviewEl = document.createElement("div");
  importPreviewEl.className = "settings-confirm-box";
  importPreviewEl.hidden = true;

  const importPreviewTextEl = document.createElement("p");
  importPreviewTextEl.className = "settings-confirm-text";

  const importPreviewActionsEl = document.createElement("div");
  importPreviewActionsEl.className = "settings-confirm-actions";

  const importConfirmBtn = document.createElement("button");
  importConfirmBtn.type = "button";
  importConfirmBtn.className = "btn btn-primary btn-sm";
  importConfirmBtn.textContent = t("ui.backup.importConfirm");

  const importCancelBtn = document.createElement("button");
  importCancelBtn.type = "button";
  importCancelBtn.className = "btn btn-ghost btn-sm";
  importCancelBtn.textContent = t("ui.backup.importCancel");

  importPreviewActionsEl.append(importConfirmBtn, importCancelBtn);
  importPreviewEl.append(importPreviewTextEl, importPreviewActionsEl);

  backupCardEl.append(
    backupTitleEl,
    lastBackupRowEl,
    backupActionsEl,
    importPreviewEl
  );

  /* 3. App Lock Section (Phase 10) */
  const lockCardEl = document.createElement("div");
  lockCardEl.className = "settings-card";

  const lockTitleEl = document.createElement("h2");
  lockTitleEl.className = "settings-section-title";
  lockTitleEl.textContent = t("ui.settings.lockSection");

  const pinStatusRowEl = document.createElement("div");
  pinStatusRowEl.className = "settings-meta-row";

  const pinStatusLabelEl = document.createElement("span");
  pinStatusLabelEl.className = "settings-meta-label";
  pinStatusLabelEl.textContent = t("ui.settings.pinStatusLabel");

  const pinStatusValueEl = document.createElement("span");
  pinStatusValueEl.className = "settings-meta-value";

  pinStatusRowEl.append(pinStatusLabelEl, pinStatusValueEl);

  const lockActionsEl = document.createElement("div");
  lockActionsEl.className = "settings-actions";

  const enablePinBtn = document.createElement("button");
  enablePinBtn.type = "button";
  enablePinBtn.className = "btn btn-primary settings-action-btn";
  enablePinBtn.textContent = t("ui.settings.enablePin");

  const changePinBtn = document.createElement("button");
  changePinBtn.type = "button";
  changePinBtn.className = "btn btn-ghost settings-action-btn";
  changePinBtn.textContent = t("ui.settings.changePin");

  const disablePinBtn = document.createElement("button");
  disablePinBtn.type = "button";
  disablePinBtn.className = "btn btn-danger settings-action-btn";
  disablePinBtn.textContent = t("ui.settings.disablePin");

  lockActionsEl.append(enablePinBtn, changePinBtn, disablePinBtn);

  const lockNoteEl = document.createElement("p");
  lockNoteEl.className = "settings-note";
  lockNoteEl.textContent = t("ui.settings.forgotPinNote");

  lockCardEl.append(lockTitleEl, pinStatusRowEl, lockActionsEl, lockNoteEl);

  /* 4. Reminders Placeholder Section (Phase 15) */
  const reminderCardEl = document.createElement("div");
  reminderCardEl.className = "settings-card settings-card-muted";

  const reminderTitleEl = document.createElement("h2");
  reminderTitleEl.className = "settings-section-title";
  reminderTitleEl.textContent = t("ui.settings.reminderSection");

  const reminderDescEl = document.createElement("p");
  reminderDescEl.className = "settings-placeholder-text";
  reminderDescEl.textContent = t("ui.settings.reminderPlaceholder");

  reminderCardEl.append(reminderTitleEl, reminderDescEl);

  /* 5. Danger Zone Section */
  const dangerCardEl = document.createElement("div");
  dangerCardEl.className = "settings-card settings-card-danger";

  const dangerTitleEl = document.createElement("h2");
  dangerTitleEl.className = "settings-section-title settings-danger-title";
  dangerTitleEl.textContent = t("ui.settings.dangerZone");

  const deleteAllBtn = document.createElement("button");
  deleteAllBtn.type = "button";
  deleteAllBtn.className = "btn btn-danger settings-action-btn";
  deleteAllBtn.textContent = t("ui.settings.deleteAll");

  const deleteConfirmBoxEl = document.createElement("div");
  deleteConfirmBoxEl.className = "settings-confirm-box settings-confirm-danger";
  deleteConfirmBoxEl.hidden = true;

  const deletePromptEl = document.createElement("p");
  deletePromptEl.className = "settings-confirm-text";
  deletePromptEl.textContent = t("ui.settings.deleteConfirmPrompt");

  const deleteInputEl = document.createElement("input");
  deleteInputEl.type = "text";
  deleteInputEl.className = "settings-confirm-input";
  deleteInputEl.autocomplete = "off";
  deleteInputEl.autocapitalize = "characters";
  deleteInputEl.spellcheck = false;
  deleteInputEl.placeholder = t("ui.settings.deleteConfirmPlaceholder");
  deleteInputEl.setAttribute("aria-label", t("ui.settings.deleteConfirmPrompt"));

  const deleteConfirmActionsEl = document.createElement("div");
  deleteConfirmActionsEl.className = "settings-confirm-actions";

  const deleteConfirmBtn = document.createElement("button");
  deleteConfirmBtn.type = "button";
  deleteConfirmBtn.className = "btn btn-danger btn-sm";
  deleteConfirmBtn.textContent = t("ui.settings.deleteConfirmButton");
  deleteConfirmBtn.disabled = true;

  const deleteCancelBtn = document.createElement("button");
  deleteCancelBtn.type = "button";
  deleteCancelBtn.className = "btn btn-ghost btn-sm";
  deleteCancelBtn.textContent = t("ui.settings.deleteCancelButton");

  deleteConfirmActionsEl.append(deleteConfirmBtn, deleteCancelBtn);
  deleteConfirmBoxEl.append(deletePromptEl, deleteInputEl, deleteConfirmActionsEl);

  dangerCardEl.append(dangerTitleEl, deleteAllBtn, deleteConfirmBoxEl);

  screenEl.append(
    headingEl,
    langCardEl,
    backupCardEl,
    lockCardEl,
    reminderCardEl,
    dangerCardEl
  );
  container.appendChild(screenEl);

  function renderState() {
    const lang = getLang();
    const pinActive = isPinEnabled();

    langViBtn.classList.toggle("is-active", lang === "vi");
    langEnBtn.classList.toggle("is-active", lang === "en");
    langViBtn.setAttribute("aria-pressed", lang === "vi" ? "true" : "false");
    langEnBtn.setAttribute("aria-pressed", lang === "en" ? "true" : "false");

    lastBackupValueEl.textContent = formatLastBackupDisplay(getLastBackupAt(), lang);

    pinStatusValueEl.textContent = pinActive
      ? t("ui.settings.pinStatusOn")
      : t("ui.settings.pinStatusOff");
    enablePinBtn.hidden = pinActive;
    changePinBtn.hidden = !pinActive;
    disablePinBtn.hidden = !pinActive;

    exportBtn.disabled = isBusy;
    importBtn.disabled = isBusy;
    importConfirmBtn.disabled = isBusy || !pendingImport;
    importCancelBtn.disabled = isBusy;
    enablePinBtn.disabled = isBusy;
    changePinBtn.disabled = isBusy;
    disablePinBtn.disabled = isBusy;
    deleteAllBtn.disabled = isBusy;

    const confirmWord = t("ui.settings.deleteConfirmWord");
    const matchesDeleteWord = deleteInputEl.value.trim() === confirmWord;
    deleteConfirmBtn.disabled = isBusy || !matchesDeleteWord;
    deleteCancelBtn.disabled = isBusy;

    if (pendingImport) {
      const fromText = pendingImport.minDate
        ? formatDateForDisplay(pendingImport.minDate, lang)
        : "—";
      const toText = pendingImport.maxDate
        ? formatDateForDisplay(pendingImport.maxDate, lang)
        : "—";
      importPreviewTextEl.textContent = t("ui.backup.importPreview", {
        count: pendingImport.count,
        from: fromText,
        to: toText,
      });
      importPreviewEl.hidden = false;
    } else {
      importPreviewEl.hidden = true;
    }
  }

  function handleSelectLang(targetLang) {
    if (getLang() === targetLang) {
      return;
    }
    setLang(targetLang);
    if (typeof onLangChange === "function") {
      onLangChange();
    }
  }

  function handleLangViClick() {
    handleSelectLang("vi");
  }

  function handleLangEnClick() {
    handleSelectLang("en");
  }

  async function handleExportClick() {
    if (isBusy) return;
    isBusy = true;
    renderState();

    try {
      const result = await exportBackupData();
      if (destroyed) return;
      if (result.status !== "cancelled") {
        showToast(t("ui.toast.exported"));
      }
    } catch (err) {
      console.error("[backup] Export failed:", err);
      if (!destroyed) {
        showToast(t("ui.toast.exportFailed"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  function handleImportBtnClick() {
    if (isBusy) return;
    fileInputEl.value = "";
    fileInputEl.click();
  }

  async function handleFileChange() {
    const file = fileInputEl.files && fileInputEl.files[0];
    fileInputEl.value = "";
    if (!file) {
      return;
    }

    isBusy = true;
    renderState();

    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (parseErr) {
        console.error("[backup] Invalid JSON syntax:", parseErr);
        pendingImport = null;
        if (!destroyed) {
          showToast(t("ui.toast.importInvalid"));
        }
        return;
      }

      const validated = validateBackupPayload(parsed);
      if (!validated.valid) {
        console.error("[backup] Invalid backup schema.");
        pendingImport = null;
        if (!destroyed) {
          showToast(t("ui.toast.importInvalid"));
        }
        return;
      }

      pendingImport = validated;
    } catch (err) {
      console.error("[backup] Failed to read backup file:", err);
      pendingImport = null;
      if (!destroyed) {
        showToast(t("ui.toast.importInvalid"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  async function handleImportConfirm() {
    if (isBusy || !pendingImport) return;
    isBusy = true;
    renderState();

    try {
      const result = await importSessions(pendingImport.sessions);
      if (destroyed) return;
      pendingImport = null;
      showToast(
        t("ui.toast.importSummary", {
          imported: result.imported,
          skipped: result.skipped,
        })
      );
    } catch (err) {
      console.error("[backup] Failed to merge imported sessions:", err);
      if (!destroyed) {
        showToast(t("ui.toast.dbOpenFailed"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  function handleImportCancel() {
    pendingImport = null;
    renderState();
  }

  async function handleEnablePinClick() {
    if (isBusy) return;
    isBusy = true;
    renderState();
    try {
      await startEnablePinFlow({ showToast });
    } catch (err) {
      console.error("[backup] Enable PIN flow failed:", err);
      if (!destroyed) {
        showToast(t("ui.toast.pinError"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  async function handleChangePinClick() {
    if (isBusy) return;
    isBusy = true;
    renderState();
    try {
      await startChangePinFlow({ showToast });
    } catch (err) {
      console.error("[backup] Change PIN flow failed:", err);
      if (!destroyed) {
        showToast(t("ui.toast.pinError"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  async function handleDisablePinClick() {
    if (isBusy) return;
    isBusy = true;
    renderState();
    try {
      await startDisablePinFlow({ showToast });
    } catch (err) {
      console.error("[backup] Disable PIN flow failed:", err);
      if (!destroyed) {
        showToast(t("ui.toast.pinError"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  function handleDeleteAllClick() {
    if (isBusy) return;
    deleteConfirmBoxEl.hidden = false;
    deleteInputEl.value = "";
    renderState();
    deleteInputEl.focus();
  }

  function handleDeleteInput() {
    renderState();
  }

  function handleDeleteCancel() {
    deleteConfirmBoxEl.hidden = true;
    deleteInputEl.value = "";
    renderState();
  }

  async function handleDeleteConfirm() {
    const confirmWord = t("ui.settings.deleteConfirmWord");
    if (isBusy || deleteInputEl.value.trim() !== confirmWord) {
      return;
    }

    isBusy = true;
    renderState();

    try {
      await clearAll();
      if (destroyed) return;
      deleteConfirmBoxEl.hidden = true;
      deleteInputEl.value = "";
      pendingImport = null;
      showToast(t("ui.toast.deletedAll"));
    } catch (err) {
      console.error("[backup] Failed to clear all sessions:", err);
      if (!destroyed) {
        showToast(t("ui.toast.deleteFailed"));
      }
    } finally {
      isBusy = false;
      if (!destroyed) {
        renderState();
      }
    }
  }

  langViBtn.addEventListener("click", handleLangViClick);
  langEnBtn.addEventListener("click", handleLangEnClick);
  exportBtn.addEventListener("click", handleExportClick);
  importBtn.addEventListener("click", handleImportBtnClick);
  fileInputEl.addEventListener("change", handleFileChange);
  importConfirmBtn.addEventListener("click", handleImportConfirm);
  importCancelBtn.addEventListener("click", handleImportCancel);
  enablePinBtn.addEventListener("click", handleEnablePinClick);
  changePinBtn.addEventListener("click", handleChangePinClick);
  disablePinBtn.addEventListener("click", handleDisablePinClick);
  deleteAllBtn.addEventListener("click", handleDeleteAllClick);
  deleteInputEl.addEventListener("input", handleDeleteInput);
  deleteConfirmBtn.addEventListener("click", handleDeleteConfirm);
  deleteCancelBtn.addEventListener("click", handleDeleteCancel);

  renderState();

  return function cleanup() {
    destroyed = true;
    langViBtn.removeEventListener("click", handleLangViClick);
    langEnBtn.removeEventListener("click", handleLangEnClick);
    exportBtn.removeEventListener("click", handleExportClick);
    importBtn.removeEventListener("click", handleImportBtnClick);
    fileInputEl.removeEventListener("change", handleFileChange);
    importConfirmBtn.removeEventListener("click", handleImportConfirm);
    importCancelBtn.removeEventListener("click", handleImportCancel);
    enablePinBtn.removeEventListener("click", handleEnablePinClick);
    changePinBtn.removeEventListener("click", handleChangePinClick);
    disablePinBtn.removeEventListener("click", handleDisablePinClick);
    deleteAllBtn.removeEventListener("click", handleDeleteAllClick);
    deleteInputEl.removeEventListener("input", handleDeleteInput);
    deleteConfirmBtn.removeEventListener("click", handleDeleteConfirm);
    deleteCancelBtn.removeEventListener("click", handleDeleteCancel);
  };
}