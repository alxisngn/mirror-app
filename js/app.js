import { openDB } from "./db.js";
import { selfTestDates } from "./dateutil.js";

const viewEl = document.getElementById("view");
const toastEl = document.getElementById("toast");
const historyBtn = document.getElementById("history-btn");
const langToggleBtn = document.getElementById("lang-toggle");

let toastTimer = null;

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

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    console.log("Service Worker registered:", registration.scope);
  } catch (err) {
    console.error("Service Worker registration failed:", err);
    showToast("Không thể đăng ký chế độ offline.");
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
    showToast("Không thể mở cơ sở dữ liệu cục bộ.");
  }

  await requestPersistentStorage();
  selfTestDates();
}

function getCurrentRoute() {
  const hash = window.location.hash;
  if (hash === "#/history") {
    return "#/history";
  }
  return "#/";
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

function renderRoute() {
  const route = getCurrentRoute();
  const isHistory = route === "#/history";

  historyBtn.classList.toggle("is-active", isHistory);
  historyBtn.setAttribute("aria-current", isHistory ? "page" : "false");

  if (isHistory) {
    renderPlaceholder("History", "History view placeholder (Phase 8).");
  } else {
    renderPlaceholder("Chat", "Chat view placeholder (Phase 4).");
  }
}

function init() {
  if (!window.location.hash) {
    window.location.replace("#/");
  }

  historyBtn.addEventListener("click", () => {
    window.location.hash = getCurrentRoute() === "#/history" ? "#/" : "#/history";
  });

  langToggleBtn.addEventListener("click", () => {
    showToast("Đổi ngôn ngữ VI/EN sẽ làm ở Phase 3.");
  });

  window.addEventListener("hashchange", renderRoute);

  renderRoute();
  registerServiceWorker();
  initDataLayer();
}

init();