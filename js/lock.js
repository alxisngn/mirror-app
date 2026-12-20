/**
 * Local 4-digit PIN lock for Mirror.
 *
 * SECURITY NOTE (honest limitation):
 * This PIN lock only protects against casual access to an unlocked phone
 * (for example, someone glancing at or tapping the app icon). It does NOT
 * protect against a determined attacker, because journal entries stored in
 * IndexedDB are NOT encrypted and localStorage can be inspected or cleared
 * via browser DevTools.
 *
 * The PIN itself is never stored. Only a random 16-byte salt and a SHA-256
 * digest (computed with Web Crypto API `crypto.subtle`) are saved in
 * localStorage.
 */

import { clearAll } from "./db.js";
import { t } from "./i18n.js";

const PIN_STORAGE_KEY = "mirror_pin_hash";
const ATTEMPTS_STORAGE_KEY = "mirror_pin_attempts";
const LOCKOUT_UNTIL_KEY = "mirror_pin_lockout_until";

const PIN_LENGTH = 4;
const SALT_BYTES = 16;
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 30 * 1000;
const AUTO_LOCK_MS = 3 * 60 * 1000;

let overlayOpen = false;
let autoLockInitialized = false;

function bytesToHex(bytes) {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0) {
    throw new Error("Invalid hex string");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isCryptoAvailable() {
  return Boolean(
    window.crypto &&
      typeof window.crypto.getRandomValues === "function" &&
      window.crypto.subtle &&
      typeof window.crypto.subtle.digest === "function"
  );
}

function generateSaltHex() {
  const salt = new Uint8Array(SALT_BYTES);
  window.crypto.getRandomValues(salt);
  return bytesToHex(salt);
}

async function hashPin(pin, saltHex) {
  if (!isCryptoAvailable()) {
    throw new Error("Web Crypto API is unavailable in this context");
  }
  const saltBytes = hexToBytes(saltHex);
  const pinBytes = new TextEncoder().encode(pin);
  const combined = new Uint8Array(saltBytes.length + pinBytes.length);
  combined.set(saltBytes, 0);
  combined.set(pinBytes, saltBytes.length);

  const digestBuffer = await window.crypto.subtle.digest("SHA-256", combined);
  return bytesToHex(new Uint8Array(digestBuffer));
}

function readStoredPinRecord() {
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.salt === "string" &&
      parsed.salt.length === SALT_BYTES * 2 &&
      typeof parsed.hash === "string" &&
      parsed.hash.length === 64
    ) {
      return parsed;
    }
    return null;
  } catch (err) {
    console.error("[lock] Failed to read PIN record:", err);
    return null;
  }
}

export function isPinEnabled() {
  return readStoredPinRecord() !== null;
}

export function isLockOverlayOpen() {
  return overlayOpen;
}

async function saveNewPin(pin) {
  const salt = generateSaltHex();
  const hash = await hashPin(pin, salt);
  localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify({ salt, hash }));
  resetAttemptState();
}

async function verifyPin(pin) {
  const record = readStoredPinRecord();
  if (!record) return false;
  const candidateHash = await hashPin(pin, record.salt);
  return constantTimeEqual(candidateHash, record.hash);
}

function clearPinStorage() {
  try {
    localStorage.removeItem(PIN_STORAGE_KEY);
    localStorage.removeItem(ATTEMPTS_STORAGE_KEY);
    localStorage.removeItem(LOCKOUT_UNTIL_KEY);
  } catch (err) {
    console.error("[lock] Failed to clear PIN storage:", err);
  }
}

function readAttemptState() {
  try {
    const rawAttempts = Number(localStorage.getItem(ATTEMPTS_STORAGE_KEY));
    const rawUntil = Number(localStorage.getItem(LOCKOUT_UNTIL_KEY));

    const attempts =
      Number.isFinite(rawAttempts) && rawAttempts > 0 ? Math.floor(rawAttempts) : 0;
    const lockoutUntil =
      Number.isFinite(rawUntil) && rawUntil > 0 ? Math.floor(rawUntil) : 0;

    if (lockoutUntil > 0 && Date.now() >= lockoutUntil) {
      resetAttemptState();
      return { attempts: 0, lockoutUntil: 0 };
    }

    return { attempts, lockoutUntil };
  } catch (err) {
    console.error("[lock] Failed to read attempt state:", err);
    return { attempts: 0, lockoutUntil: 0 };
  }
}

function resetAttemptState() {
  try {
    localStorage.removeItem(ATTEMPTS_STORAGE_KEY);
    localStorage.removeItem(LOCKOUT_UNTIL_KEY);
  } catch (err) {
    console.error("[lock] Failed to reset attempt state:", err);
  }
}

function recordFailedAttempt() {
  const current = readAttemptState();
  const nextAttempts = current.attempts + 1;
  let lockoutUntil = current.lockoutUntil;

  if (nextAttempts >= MAX_ATTEMPTS) {
    lockoutUntil = Date.now() + LOCKOUT_MS;
  }

  try {
    localStorage.setItem(ATTEMPTS_STORAGE_KEY, String(nextAttempts));
    if (lockoutUntil > 0) {
      localStorage.setItem(LOCKOUT_UNTIL_KEY, String(lockoutUntil));
    }
  } catch (err) {
    console.error("[lock] Failed to persist attempt counter:", err);
  }

  return { attempts: nextAttempts, lockoutUntil };
}

/**
 * Full-screen dark PIN overlay supporting 4 modes:
 * - "unlock": required on app start or resume (>3 min); cannot be cancelled; includes Forgot PIN wipe flow.
 * - "setup": enter new 4-digit PIN twice.
 * - "change": verify current PIN, then enter new 4-digit PIN twice.
 * - "disable": verify current PIN, then remove PIN lock.
 *
 * @param {{ mode: "unlock" | "setup" | "change" | "disable", showToast?: (msg: string) => void }} options
 * @returns {Promise<{ ok: boolean, wiped?: boolean }>}
 */
function openPinOverlay({ mode, showToast }) {
  if (overlayOpen) {
    return Promise.resolve({ ok: false });
  }

  if (!isCryptoAvailable() && mode !== "unlock") {
    if (typeof showToast === "function") {
      showToast(t("ui.toast.pinCryptoUnsupported"));
    }
    return Promise.resolve({ ok: false });
  }

  overlayOpen = true;

  return new Promise((resolve) => {
    const canCancel = mode !== "unlock";

    let step =
      mode === "setup"
        ? "new"
        : mode === "change" || mode === "disable"
          ? "verify_current"
          : "unlock";

    let digits = "";
    let firstNewPin = "";
    let isBusy = false;
    let showingForgot = false;
    let countdownTimer = null;
    let closed = false;

    const overlayEl = document.createElement("div");
    overlayEl.className = "lock-overlay";
    overlayEl.setAttribute("role", "dialog");
    overlayEl.setAttribute("aria-modal", "true");

    const panelEl = document.createElement("div");
    panelEl.className = "lock-panel";

    /* Top bar inside overlay (Cancel button for settings flows) */
    const headerBarEl = document.createElement("div");
    headerBarEl.className = "lock-top-row";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-link lock-cancel-btn";
    cancelBtn.textContent = t("ui.settings.deleteCancelButton");
    cancelBtn.hidden = !canCancel;

    headerBarEl.appendChild(cancelBtn);

    /* PIN Entry View */
    const pinViewEl = document.createElement("div");
    pinViewEl.className = "lock-pin-view";

    const titleEl = document.createElement("h1");
    titleEl.className = "lock-title";
    if (mode === "setup") {
      titleEl.textContent = t("ui.lock.setupTitle");
    } else if (mode === "change") {
      titleEl.textContent = t("ui.lock.changeTitle");
    } else if (mode === "disable") {
      titleEl.textContent = t("ui.lock.disableTitle");
    } else {
      titleEl.textContent = t("ui.lock.title");
    }
    overlayEl.setAttribute("aria-label", titleEl.textContent);

    const subtitleEl = document.createElement("p");
    subtitleEl.className = "lock-subtitle";

    const dotsEl = document.createElement("div");
    dotsEl.className = "lock-dots";
    dotsEl.setAttribute("aria-live", "polite");

    const dotNodes = [];
    for (let i = 0; i < PIN_LENGTH; i += 1) {
      const dot = document.createElement("span");
      dot.className = "lock-dot";
      dotsEl.appendChild(dot);
      dotNodes.push(dot);
    }

    const messageEl = document.createElement("p");
    messageEl.className = "lock-message";
    messageEl.setAttribute("role", "alert");

    const keypadEl = document.createElement("div");
    keypadEl.className = "lock-keypad";
    keypadEl.setAttribute("role", "group");
    keypadEl.setAttribute("aria-label", t("ui.lock.keypadAria"));

    const digitButtons = [];
    const keypadLayout = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "backspace"];

    let backspaceBtn = null;

    keypadLayout.forEach((key) => {
      if (key === "") {
        const spacer = document.createElement("div");
        spacer.className = "lock-key-spacer";
        spacer.setAttribute("aria-hidden", "true");
        keypadEl.appendChild(spacer);
        return;
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "lock-key";

      if (key === "backspace") {
        btn.classList.add("lock-key-action");
        btn.textContent = "⌫";
        btn.setAttribute("aria-label", t("ui.lock.backspaceAria"));
        btn.dataset.action = "backspace";
        backspaceBtn = btn;
      } else {
        btn.textContent = key;
        btn.dataset.digit = key;
        digitButtons.push(btn);
      }

      keypadEl.appendChild(btn);
    });

    const forgotBtn = document.createElement("button");
    forgotBtn.type = "button";
    forgotBtn.className = "btn btn-link lock-forgot-btn";
    forgotBtn.textContent = t("ui.lock.forgotPin");
    forgotBtn.hidden = mode !== "unlock";

    pinViewEl.append(titleEl, subtitleEl, dotsEl, messageEl, keypadEl, forgotBtn);

    /* Forgot PIN Wipe View (mode === "unlock" only) */
    const forgotViewEl = document.createElement("div");
    forgotViewEl.className = "lock-forgot-view";
    forgotViewEl.hidden = true;

    const forgotTitleEl = document.createElement("h2");
    forgotTitleEl.className = "lock-title";
    forgotTitleEl.textContent = t("ui.lock.forgotPin");

    const forgotExplainEl = document.createElement("p");
    forgotExplainEl.className = "lock-forgot-explain";
    forgotExplainEl.textContent = t("ui.lock.forgotPinExplain");

    const wipeBoxEl = document.createElement("div");
    wipeBoxEl.className = "settings-confirm-box settings-confirm-danger";

    const wipePromptEl = document.createElement("p");
    wipePromptEl.className = "settings-confirm-text";
    wipePromptEl.textContent = t("ui.settings.deleteConfirmPrompt");

    const wipeInputEl = document.createElement("input");
    wipeInputEl.type = "text";
    wipeInputEl.className = "settings-confirm-input";
    wipeInputEl.autocomplete = "off";
    wipeInputEl.autocapitalize = "characters";
    wipeInputEl.spellcheck = false;
    wipeInputEl.placeholder = t("ui.settings.deleteConfirmPlaceholder");
    wipeInputEl.setAttribute("aria-label", t("ui.settings.deleteConfirmPrompt"));

    const wipeActionsEl = document.createElement("div");
    wipeActionsEl.className = "settings-confirm-actions";

    const wipeConfirmBtn = document.createElement("button");
    wipeConfirmBtn.type = "button";
    wipeConfirmBtn.className = "btn btn-danger btn-sm";
    wipeConfirmBtn.textContent = t("ui.settings.deleteConfirmButton");
    wipeConfirmBtn.disabled = true;

    const backToPinBtn = document.createElement("button");
    backToPinBtn.type = "button";
    backToPinBtn.className = "btn btn-ghost btn-sm";
    backToPinBtn.textContent = t("ui.lock.backToPin");

    wipeActionsEl.append(backToPinBtn, wipeConfirmBtn);
    wipeBoxEl.append(wipePromptEl, wipeInputEl, wipeActionsEl);
    forgotViewEl.append(forgotTitleEl, forgotExplainEl, wipeBoxEl);

    panelEl.append(headerBarEl, pinViewEl, forgotViewEl);
    overlayEl.appendChild(panelEl);

    const toastEl = document.getElementById("toast");
    if (toastEl && toastEl.parentNode === document.body) {
      document.body.insertBefore(overlayEl, toastEl);
    } else {
      document.body.appendChild(overlayEl);
    }

    function getStepSubtitle() {
      if (step === "unlock") return t("ui.lock.enterPin");
      if (step === "verify_current") return t("ui.lock.enterCurrentPin");
      if (step === "new") return t("ui.lock.enterNewPin");
      return t("ui.lock.confirmPin");
    }

    function needsLockoutCheck() {
      return step === "unlock" || step === "verify_current";
    }

    function stopCountdown() {
      if (countdownTimer !== null) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
    }

    function isCurrentlyLockedOut() {
      if (!needsLockoutCheck()) return false;
      const state = readAttemptState();
      return state.lockoutUntil > Date.now();
    }

    function setKeypadDisabled(disabled) {
      digitButtons.forEach((btn) => {
        btn.disabled = disabled;
      });
      if (backspaceBtn) {
        backspaceBtn.disabled = disabled || digits.length === 0;
      }
    }

    function renderDots() {
      for (let i = 0; i < dotNodes.length; i += 1) {
        dotNodes[i].classList.toggle("is-filled", i < digits.length);
      }
    }

    function triggerShake() {
      dotsEl.classList.remove("is-shaking");
      // Force reflow so the animation replays reliably
      void dotsEl.offsetWidth;
      dotsEl.classList.add("is-shaking");
    }

    function syncLockoutUI() {
      if (!needsLockoutCheck()) {
        stopCountdown();
        setKeypadDisabled(isBusy);
        return false;
      }

      const state = readAttemptState();
      const remainingMs = state.lockoutUntil - Date.now();

      if (remainingMs > 0) {
        const seconds = Math.ceil(remainingMs / 1000);
        messageEl.textContent = t("ui.lock.lockedOut", { seconds });
        setKeypadDisabled(true);

        if (countdownTimer === null) {
          countdownTimer = setInterval(() => {
            if (closed) {
              stopCountdown();
              return;
            }
            const nextState = readAttemptState();
            const nextRemaining = nextState.lockoutUntil - Date.now();
            if (nextRemaining <= 0) {
              stopCountdown();
              messageEl.textContent = "";
              setKeypadDisabled(isBusy);
            } else {
              const nextSeconds = Math.ceil(nextRemaining / 1000);
              messageEl.textContent = t("ui.lock.lockedOut", { seconds: nextSeconds });
            }
          }, 250);
        }
        return true;
      }

      stopCountdown();
      setKeypadDisabled(isBusy);
      return false;
    }

    function renderUI() {
      pinViewEl.hidden = showingForgot;
      forgotViewEl.hidden = !showingForgot;

      subtitleEl.textContent = getStepSubtitle();
      renderDots();

      const confirmWord = t("ui.settings.deleteConfirmWord");
      wipeConfirmBtn.disabled = isBusy || wipeInputEl.value.trim() !== confirmWord;
      backToPinBtn.disabled = isBusy;
      cancelBtn.disabled = isBusy;

      if (!showingForgot) {
        syncLockoutUI();
      }
    }

    function cleanupAndResolve(result) {
      if (closed) return;
      closed = true;
      stopCountdown();
      keypadEl.removeEventListener("click", handleKeypadClick);
      cancelBtn.removeEventListener("click", handleCancelClick);
      forgotBtn.removeEventListener("click", handleForgotClick);
      backToPinBtn.removeEventListener("click", handleBackToPinClick);
      wipeInputEl.removeEventListener("input", handleWipeInput);
      wipeConfirmBtn.removeEventListener("click", handleWipeConfirm);
      document.removeEventListener("keydown", handleKeyDown);
      overlayEl.remove();
      overlayOpen = false;
      resolve(result);
    }

    async function handlePinComplete(enteredPin) {
      if (isBusy || closed) return;
      isBusy = true;
      setKeypadDisabled(true);

      try {
        if (step === "unlock" || step === "verify_current") {
          const matched = await verifyPin(enteredPin);
          if (closed) return;

          if (!matched) {
            digits = "";
            const nextState = recordFailedAttempt();
            triggerShake();
            if (nextState.lockoutUntil > Date.now()) {
              syncLockoutUI();
            } else {
              messageEl.textContent = t("ui.lock.wrongPin");
            }
            return;
          }

          resetAttemptState();
          messageEl.textContent = "";

          if (step === "unlock") {
            cleanupAndResolve({ ok: true });
            return;
          }

          if (mode === "disable") {
            clearPinStorage();
            if (typeof showToast === "function") {
              showToast(t("ui.toast.pinDisabled"));
            }
            cleanupAndResolve({ ok: true });
            return;
          }

          if (mode === "change") {
            digits = "";
            step = "new";
            return;
          }
        } else if (step === "new") {
          firstNewPin = enteredPin;
          digits = "";
          messageEl.textContent = "";
          step = "confirm";
          return;
        } else if (step === "confirm") {
          if (enteredPin !== firstNewPin) {
            firstNewPin = "";
            digits = "";
            step = "new";
            triggerShake();
            messageEl.textContent = t("ui.lock.mismatch");
            return;
          }

          await saveNewPin(enteredPin);
          if (closed) return;

          if (typeof showToast === "function") {
            showToast(
              mode === "change" ? t("ui.toast.pinChanged") : t("ui.toast.pinEnabled")
            );
          }
          cleanupAndResolve({ ok: true });
          return;
        }
      } catch (err) {
        console.error("[lock] PIN operation failed:", err);
        digits = "";
        if (typeof showToast === "function") {
          showToast(
            !isCryptoAvailable()
              ? t("ui.toast.pinCryptoUnsupported")
              : t("ui.toast.pinError")
          );
        }
      } finally {
        isBusy = false;
        if (!closed) {
          renderUI();
        }
      }
    }

    function appendDigit(digit) {
      if (isBusy || showingForgot || isCurrentlyLockedOut()) return;
      if (digits.length >= PIN_LENGTH) return;

      messageEl.textContent = "";
      digits += digit;
      renderDots();
      if (backspaceBtn) {
        backspaceBtn.disabled = false;
      }

      if (digits.length === PIN_LENGTH) {
        const snapshot = digits;
        handlePinComplete(snapshot);
      }
    }

    function deleteDigit() {
      if (isBusy || showingForgot || isCurrentlyLockedOut()) return;
      if (digits.length === 0) return;

      digits = digits.slice(0, -1);
      renderDots();
      if (backspaceBtn) {
        backspaceBtn.disabled = digits.length === 0;
      }
    }

    function handleKeypadClick(event) {
      const btn = event.target.closest("button");
      if (!btn || btn.disabled) return;

      if (btn.dataset.action === "backspace") {
        deleteDigit();
        return;
      }

      if (btn.dataset.digit) {
        appendDigit(btn.dataset.digit);
      }
    }

    function handleKeyDown(event) {
      if (closed) return;

      if (event.key === "Escape" && canCancel && !isBusy) {
        event.preventDefault();
        cleanupAndResolve({ ok: false });
        return;
      }

      if (showingForgot) {
        return;
      }

      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        appendDigit(event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        deleteDigit();
      }
    }

    function handleCancelClick() {
      if (!canCancel || isBusy) return;
      cleanupAndResolve({ ok: false });
    }

    function handleForgotClick() {
      if (isBusy) return;
      showingForgot = true;
      wipeInputEl.value = "";
      renderUI();
      wipeInputEl.focus();
    }

    function handleBackToPinClick() {
      if (isBusy) return;
      showingForgot = false;
      wipeInputEl.value = "";
      renderUI();
    }

    function handleWipeInput() {
      renderUI();
    }

    async function handleWipeConfirm() {
      const confirmWord = t("ui.settings.deleteConfirmWord");
      if (isBusy || wipeInputEl.value.trim() !== confirmWord) {
        return;
      }

      isBusy = true;
      renderUI();

      try {
        await clearAll();
        clearPinStorage();
        if (typeof showToast === "function") {
          showToast(t("ui.toast.deletedAll"));
        }
        cleanupAndResolve({ ok: true, wiped: true });
      } catch (err) {
        console.error("[lock] Failed to wipe data from Forgot PIN flow:", err);
        if (typeof showToast === "function") {
          showToast(t("ui.toast.deleteFailed"));
        }
      } finally {
        isBusy = false;
        if (!closed) {
          renderUI();
        }
      }
    }

    keypadEl.addEventListener("click", handleKeypadClick);
    cancelBtn.addEventListener("click", handleCancelClick);
    forgotBtn.addEventListener("click", handleForgotClick);
    backToPinBtn.addEventListener("click", handleBackToPinClick);
    wipeInputEl.addEventListener("input", handleWipeInput);
    wipeConfirmBtn.addEventListener("click", handleWipeConfirm);
    document.addEventListener("keydown", handleKeyDown);

    renderUI();
  });
}

export function showLockScreen({ showToast } = {}) {
  return openPinOverlay({ mode: "unlock", showToast });
}

export function startEnablePinFlow({ showToast } = {}) {
  return openPinOverlay({ mode: "setup", showToast });
}

export function startChangePinFlow({ showToast } = {}) {
  return openPinOverlay({ mode: "change", showToast });
}

export function startDisablePinFlow({ showToast } = {}) {
  return openPinOverlay({ mode: "disable", showToast });
}

/**
 * Re-lock the app when returning from background after more than 3 minutes.
 * Calls `onLock` BEFORE showing the overlay so underlying journal DOM is cleared.
 * Calls `onUnlock` AFTER successful PIN entry (or Forgot PIN wipe).
 */
export function setupAutoLock({ onLock, onUnlock, showToast } = {}) {
  if (autoLockInitialized) {
    return;
  }
  autoLockInitialized = true;

  let hiddenAt = null;

  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "hidden") {
      if (isPinEnabled() && !overlayOpen) {
        hiddenAt = Date.now();
      }
      return;
    }

    if (document.visibilityState === "visible" && hiddenAt !== null) {
      const elapsed = Date.now() - hiddenAt;
      hiddenAt = null;

      if (!isPinEnabled() || overlayOpen) {
        return;
      }

      if (elapsed > AUTO_LOCK_MS) {
        try {
          if (typeof onLock === "function") {
            onLock();
          }
          const result = await showLockScreen({ showToast });
          if (typeof onUnlock === "function") {
            onUnlock(result);
          }
        } catch (err) {
          console.error("[lock] Auto-lock cycle failed:", err);
          if (typeof showToast === "function") {
            showToast(t("ui.toast.pinError"));
          }
        }
      }
    }
  });
}