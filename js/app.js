import { openDB } from "./db.js";
import { selfTestDates } from "./dateutil.js";
import { loadContent, getLang, setLang, t } from "./i18n.js";
import { mountChat } from "./chat.js";

const viewEl = document.getElementById("view");
const toastEl = document.getElementById("toast");
const appTitleEl = document.getElementById("app-title");
const historyBtn = document.getElementById("history-btn");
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

  const dayMatch = /^#\/day\/(\d{4}-\d{2}-\d{2})$/.exec(hash);
  if (dayMatch && isValidDateString(dayMatch[1])) {
    return { name: "day", date: dayMatch[1] };
  }

  return { name: "today", date: null };
}

function renderPlaceholder(titleText, bodyText) {
  viewEl.replaceChildren();

  const card = document.createElement("section");
  card.className = "placeholder-card";

  const title = document.createElement("h1");
  title.className = "placeholder-title";
  title.textContent = titleText;

  const text = document.createElement("p");
  text.className = "placeholder-text";
  text.textContent = bodyText;

  card.append(title, text);
  viewEl.appendChild(card);
}

function renderChrome(route) {
  const lang = getLang();
  const isHistory = route.name === "history";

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
}

function renderRoute() {
  if (typeof cleanupCurrentView === "function") {
    cleanupCurrentView();
    cleanupCurrentView = null;
  }

  const route = getCurrentRoute();
  const isHistory = route.name === "history";

  renderChrome(route);
  viewEl.classList.toggle("view-chat", !isHistory);

  if (isHistory) {
    renderPlaceholder(
      t("ui.history.placeholderTitle"),
      t("ui.history.placeholderBody")
    );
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

  langToggleBtn.addEventListener("click", () => {
    const nextLang = getLang() === "vi" ? "en" : "vi";
    setLang(nextLang);
    renderRoute();
    showToast(t("ui.toast.langSwitched"));
  });

  window.addEventListener("hashchange", renderRoute);

  await initDataLayer();
  renderRoute();
  registerServiceWorker();
}

init();