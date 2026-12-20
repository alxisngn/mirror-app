import { openDB } from "./db.js";
import { selfTestDates } from "./dateutil.js";
import { loadContent, getLang, setLang, t } from "./i18n.js";
import { mountChat } from "./chat.js";
import { mountHistory } from "./history.js";
import { mountSettings } from "./backup.js";
import {
  isLockOverlayOpen,
  isPinEnabled,
  setupAutoLock,
  showLockScreen,
} from "./lock.js";

const appShellEl = document.querySelector(".app-shell");
const viewEl = document.getElementById("view");
const toastEl = document.getElementById("toast");
const appTitleEl = document.getElementById("app-title");
const historyBtn = document.getElementById("history-btn");
const settingsBtn = document.getElementById("settings-btn");
const langToggleBtn = document.getElementById("lang-toggle");

let toastTimer = null;
let cleanupCurrentView = null;

export function showToast(message, duration = 2600) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add("show");

  if (toastTimer) {
    clearTimeout(toastTimer);
  }
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
    toastTimer = null;
  }, duration);
}

function setupViewportHeight() {
  const vv = window.visualViewport;
  if (!vv) {
    return;
  }

  const syncViewport = () => {
    document.documentElement.style.setProperty("--app-height", `${vv.height}px`);
    const keyboardOpen = window.innerHeight - vv.height > 100;
    document.body.classList.toggle("keyboard-open", keyboardOpen);

    if (vv.offsetTop > 0) {
      window.scrollTo(0, 0);
    }
  };

  syncViewport();
  vv.addEventListener("resize", syncViewport);
  vv.addEventListener("scroll", syncViewport);
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    console.log("Service Worker registered:", registration.scope);
  } catch (err) {
    console.error("Service Worker registration failed:", err);
    showToast(t("ui.toast.offlineFailed"));
  }
}

async function requestPersistentStorage() {
  if (!navigator.storage || typeof navigator.storage.persist !== "function") {
    console.log("Persistent storage API not supported.");
    return;
  }
  try {
    const granted = await navigator.storage.persist();
    console.log("Persistent storage granted:", granted);
  } catch (err) {
    console.error("Persistent storage request failed:", err);
  }
}

async function initDataLayer() {
  try {
    await openDB();
    console.log("IndexedDB mirror-db opened.");
  } catch (err) {
    console.error("Failed to open IndexedDB:", err);
    showToast(t("ui.toast.dbOpenFailed"));
  }

  await requestPersistentStorage();
  selfTestDates();
}

function isValidDateString(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));

  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function getCurrentRoute() {
  const hash = window.location.hash || "#/";
  if (hash === "#/history") {
    return { name: "history", date: null };
  }
  if (hash === "#/settings") {
    return { name: "settings", date: null };
  }

  const dayMatch = /^#\/day\/(\d{4}-\d{2}-\d{2})$/.exec(hash);
  if (dayMatch && isValidDateString(dayMatch[1])) {
    return { name: "day", date: dayMatch[1] };
  }

  return { name: "today", date: null };
}

function renderChrome(route) {
  const lang = getLang();
  const isHistory = route.name === "history";
  const isSettings = route.name === "settings";

  document.documentElement.lang = lang;

  if (appTitleEl) {
    appTitleEl.textContent = t("ui.nav.appTitle");
  }

  const langAria = t("ui.nav.langToggleAria");
  langToggleBtn.dataset.lang = lang;
  langToggleBtn.setAttribute("aria-label", langAria);
  langToggleBtn.setAttribute("title", `${langAria} (${lang.toUpperCase()})`);

  const historyLabel = isHistory ? t("ui.nav.backToChat") : t("ui.nav.history");
  historyBtn.setAttribute("aria-label", historyLabel);
  historyBtn.setAttribute("title", historyLabel);
  historyBtn.classList.toggle("is-active", isHistory);
  historyBtn.setAttribute("aria-current", isHistory ? "page" : "false");

  const settingsLabel = isSettings ? t("ui.nav.backToChat") : t("ui.nav.settings");
  settingsBtn.setAttribute("aria-label", settingsLabel);
  settingsBtn.setAttribute("title", settingsLabel);
  settingsBtn.classList.toggle("is-active", isSettings);
  settingsBtn.setAttribute("aria-current", isSettings ? "page" : "false");
}

function handleLanguageChanged() {
  renderRoute();
  showToast(t("ui.toast.langSwitched"));
}

function clearViewForLock() {
  if (typeof cleanupCurrentView === "function") {
    cleanupCurrentView();
    cleanupCurrentView = null;
  }
  viewEl.replaceChildren();
  if (appShellEl) {
    appShellEl.hidden = true;
  }
}

function restoreViewAfterUnlock(result) {
  if (appShellEl) {
    appShellEl.hidden = false;
  }
  if (result && result.wiped && window.location.hash !== "#/") {
    window.location.hash = "#/";
    return;
  }
  renderRoute();
}

function renderRoute() {
  if (isLockOverlayOpen()) {
    return;
  }

  if (typeof cleanupCurrentView === "function") {
    cleanupCurrentView();
    cleanupCurrentView = null;
  }

  const route = getCurrentRoute();
  const isChatView = route.name === "today" || route.name === "day";

  renderChrome(route);
  viewEl.classList.toggle("view-chat", isChatView);

  if (route.name === "history") {
    cleanupCurrentView = mountHistory(viewEl, { showToast });
  } else if (route.name === "settings") {
    cleanupCurrentView = mountSettings(viewEl, {
      showToast,
      onLangChange: handleLanguageChanged,
    });
  } else {
    cleanupCurrentView = mountChat(viewEl, {
      showToast,
      targetDate: route.date,
    });
  }
}

async function init() {
  if (!window.location.hash) {
    window.location.replace("#/");
  }

  // Hide app shell immediately when PIN is enabled so no content flashes before unlock.
  if (isPinEnabled() && appShellEl) {
    appShellEl.hidden = true;
  }

  setupViewportHeight();

  try {
    await loadContent();
  } catch (err) {
    console.error("Failed to load content.json:", err);
    showToast("Không thể tải nội dung ứng dụng.");
  }

  historyBtn.addEventListener("click", () => {
    window.location.hash =
      getCurrentRoute().name === "history" ? "#/" : "#/history";
  });

  settingsBtn.addEventListener("click", () => {
    window.location.hash =
      getCurrentRoute().name === "settings" ? "#/" : "#/settings";
  });

  langToggleBtn.addEventListener("click", () => {
    const nextLang = getLang() === "vi" ? "en" : "vi";
    setLang(nextLang);
    handleLanguageChanged();
  });

  window.addEventListener("hashchange", renderRoute);

  await initDataLayer();

  if (isPinEnabled()) {
    clearViewForLock();
    const unlockResult = await showLockScreen({ showToast });
    restoreViewAfterUnlock(unlockResult);
  } else {
    renderRoute();
  }

  setupAutoLock({
    onLock: clearViewForLock,
    onUnlock: restoreViewAfterUnlock,
    showToast,
  });

  registerServiceWorker();
}

init();