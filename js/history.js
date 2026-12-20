import { getAllSessions, importSessions } from "./db.js";
import { getJournalDate, addDays, formatDateForDisplay } from "./dateutil.js";
import { getLang, getEmotionTypes, t } from "./i18n.js";

const PAGE_SIZE = 30;
const SUMMARY_MAX_CHARS = 100;
const SEARCH_DEBOUNCE_MS = 120;
const SESSIONS_UPDATED_EVENT = "mirror:sessions-updated";

/**
 * Normalize text for case-insensitive and Vietnamese-diacritic-insensitive search.
 * NFD decomposes accents; đ/Đ are handled explicitly because NFD does not decompose them.
 * @param {string} str
 * @returns {string}
 */
function normalizeSearchText(str) {
  if (!str) return "";
  return String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();
}

function clampIntensity(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 2;
  return Math.max(1, Math.min(3, Math.round(num)));
}

function formatIntensityDots(intensity) {
  return "•".repeat(clampIntensity(intensity));
}

function truncateText(text, maxLen = SUMMARY_MAX_CHARS) {
  if (!text) return "—";
  const cleaned = String(text).replace(/\s+/g, " ").trim();
  if (!cleaned) return "—";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trimEnd()}…`;
}

function getEmotionLabel(id) {
  const translated = t(`emotions.${id}`);
  return translated === `emotions.${id}` ? id : translated;
}

function buildSummary(session) {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const emotions = Array.isArray(session.emotions) ? session.emotions : [];

  const firstFactUser = messages.find(
    (m) => m && m.sender === "user" && m.layer === "fact" && m.text && m.text.trim()
  );
  const factText = firstFactUser ? truncateText(firstFactUser.text, SUMMARY_MAX_CHARS) : "—";

  const emotionText =
    emotions.length > 0
      ? emotions
          .map((em) => `${getEmotionLabel(em.id)} ${formatIntensityDots(em.intensity)}`)
          .join(", ")
      : "—";

  let questionText = "—";
  if (!session.skippedLayer3) {
    const firstQuestionUser = messages.find(
      (m) => m && m.sender === "user" && m.layer === "question" && m.text && m.text.trim()
    );
    if (firstQuestionUser) {
      questionText = truncateText(firstQuestionUser.text, SUMMARY_MAX_CHARS);
    }
  }

  return {
    fact: factText,
    emotion: emotionText,
    question: questionText,
  };
}

function prepareSessionItems(rawSessions) {
  const sorted = [...rawSessions].sort((a, b) => {
    const dateA = String(a?.date || "");
    const dateB = String(b?.date || "");
    if (dateA !== dateB) {
      return dateB.localeCompare(dateA);
    }
    return (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0);
  });

  return sorted.map((session) => {
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const combinedText = messages.map((m) => (m && m.text ? m.text : "")).join("\n");
    const emotionIds = new Set(
      (Array.isArray(session.emotions) ? session.emotions : [])
        .map((e) => e && e.id)
        .filter(Boolean)
    );

    return {
      session,
      emotionIds,
      normalizedText: normalizeSearchText(combinedText),
    };
  });
}

function createEmotionChipsRow(emotions) {
  if (!Array.isArray(emotions) || emotions.length === 0) {
    return null;
  }

  const row = document.createElement("div");
  row.className = "history-card-emotions";

  for (const em of emotions) {
    if (!em || !em.id) continue;
    const chip = document.createElement("span");
    chip.className = "history-emotion-pill";

    const labelSpan = document.createElement("span");
    labelSpan.textContent = getEmotionLabel(em.id);

    const dotsSpan = document.createElement("span");
    dotsSpan.className = "history-emotion-dots";
    dotsSpan.textContent = formatIntensityDots(em.intensity);

    chip.append(labelSpan, dotsSpan);
    row.appendChild(chip);
  }

  return row.childElementCount > 0 ? row : null;
}

function createSummaryBlock(session) {
  const summary = buildSummary(session);
  const list = document.createElement("dl");
  list.className = "history-summary";

  const rows = [
    { label: t("ui.history.summaryFact"), value: summary.fact },
    { label: t("ui.history.summaryEmotion"), value: summary.emotion },
    { label: t("ui.history.summaryQuestion"), value: summary.question },
  ];

  for (const item of rows) {
    const row = document.createElement("div");
    row.className = "history-summary-row";

    const dt = document.createElement("dt");
    dt.className = "history-summary-label";
    dt.textContent = item.label;

    const dd = document.createElement("dd");
    dd.className = "history-summary-value";
    dd.textContent = item.value;

    row.append(dt, dd);
    list.appendChild(row);
  }

  return list;
}

function createTranscriptBlock(session) {
  const wrap = document.createElement("div");
  wrap.className = "history-transcript";

  const messages = Array.isArray(session.messages) ? session.messages : [];
  if (messages.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "history-transcript-empty";
    emptyMsg.textContent = "—";
    wrap.appendChild(emptyMsg);
    return wrap;
  }

  const list = document.createElement("div");
  list.className = "history-transcript-list";

  let freeDividerInserted = false;
  for (const msg of messages) {
    if (!msg || !msg.text) continue;

    if (msg.layer === "free" && !freeDividerInserted) {
      freeDividerInserted = true;
      const divider = document.createElement("div");
      divider.className = "free-divider";
      const label = document.createElement("span");
      label.className = "free-divider-label";
      label.textContent = t("ui.chat.freeDivider");
      divider.appendChild(label);
      list.appendChild(divider);
    }

    const bubble = document.createElement("div");
    bubble.className =
      msg.sender === "user"
        ? "bubble bubble-user history-bubble"
        : "bubble bubble-bot history-bubble";
    bubble.textContent = msg.text;
    list.appendChild(bubble);
  }

  wrap.appendChild(list);
  return wrap;
}

function createOpenDayButton(dateStr) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-ghost btn-sm history-open-day-btn";
  btn.textContent = t("ui.history.openDay");
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    window.location.hash = `#/day/${dateStr}`;
  });
  return btn;
}

function createSessionCard(session, viewMode, lang) {
  const card = document.createElement("article");
  card.className = `history-card history-card--${viewMode}`;

  const isDraft = session.status === "draft";
  const statusText = isDraft
    ? t("ui.history.statusDraft")
    : t("ui.history.statusCompleted");

  const header = document.createElement("div");
  header.className = "history-card-header";

  const dateEl = document.createElement("time");
  dateEl.className = "history-card-date";
  dateEl.dateTime = session.date;
  dateEl.textContent = formatDateForDisplay(session.date, lang);

  const metaRight = document.createElement("div");
  metaRight.className = "history-card-meta";

  const badge = document.createElement("span");
  badge.className = isDraft
    ? "history-status-badge is-draft"
    : "history-status-badge is-completed";
  badge.textContent = statusText;
  metaRight.appendChild(badge);

  const emotionRow = createEmotionChipsRow(session.emotions);

  if (viewMode === "summary") {
    header.append(dateEl, metaRight);
    card.appendChild(header);

    if (emotionRow) {
      card.appendChild(emotionRow);
    }

    card.appendChild(createSummaryBlock(session));

    const footer = document.createElement("div");
    footer.className = "history-card-footer";
    footer.appendChild(createOpenDayButton(session.date));
    card.appendChild(footer);

    return card;
  }

  // Conversation mode ("Hội thoại"): expandable on tap, read-only transcript + Open day button
  const chevron = document.createElement("span");
  chevron.className = "history-chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.textContent = "▾";
  metaRight.appendChild(chevron);

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "history-card-toggle";
  toggleBtn.setAttribute("aria-expanded", "false");

  header.append(dateEl, metaRight);
  toggleBtn.appendChild(header);

  if (emotionRow) {
    toggleBtn.appendChild(emotionRow);
  }

  // Show a compact 3-line summary preview when collapsed
  const preview = createSummaryBlock(session);
  preview.classList.add("history-summary-preview");
  toggleBtn.appendChild(preview);

  const expandBody = document.createElement("div");
  expandBody.className = "history-card-expand";
  expandBody.hidden = true;

  let transcriptRendered = false;

  toggleBtn.addEventListener("click", () => {
    const willExpand = expandBody.hidden;
    expandBody.hidden = !willExpand;
    card.classList.toggle("is-expanded", willExpand);
    toggleBtn.setAttribute("aria-expanded", String(willExpand));

    if (willExpand && !transcriptRendered) {
      transcriptRendered = true;
      expandBody.appendChild(createTranscriptBlock(session));

      const footer = document.createElement("div");
      footer.className = "history-card-footer";
      footer.appendChild(createOpenDayButton(session.date));
      expandBody.appendChild(footer);
    }
  });

  card.append(toggleBtn, expandBody);
  return card;
}

/**
 * Mount the History view into the given container element.
 * @param {HTMLElement} container
 * @param {{ showToast: (msg: string, duration?: number) => void }} options
 * @returns {() => void} cleanup function
 */
export function mountHistory(container, { showToast }) {
  container.replaceChildren();

  const lang = getLang();
  const emotionTypes = getEmotionTypes();
  const allEmotionIds = Object.keys(emotionTypes);

  let isMounted = true;
  let allItems = [];
  let filteredItems = [];
  let renderedCount = 0;
  let viewMode = "summary"; // "summary" | "chat"
  let draftsOnly = false;
  let searchQuery = "";
  let searchTimer = null;
  const selectedEmotions = new Set();

  // Root layout
  const screen = document.createElement("section");
  screen.className = "history-screen";

  // Controls wrapper
  const controls = document.createElement("div");
  controls.className = "history-controls";

  // 1. Segmented control (View Mode)
  const segmented = document.createElement("div");
  segmented.className = "segmented-control";
  segmented.setAttribute("role", "group");
  segmented.setAttribute("aria-label", t("ui.nav.history"));

  const summaryModeBtn = document.createElement("button");
  summaryModeBtn.type = "button";
  summaryModeBtn.className = "segmented-btn is-active";
  summaryModeBtn.textContent = t("ui.history.modeSummary");
  summaryModeBtn.setAttribute("aria-pressed", "true");

  const chatModeBtn = document.createElement("button");
  chatModeBtn.type = "button";
  chatModeBtn.className = "segmented-btn";
  chatModeBtn.textContent = t("ui.history.modeChat");
  chatModeBtn.setAttribute("aria-pressed", "false");

  segmented.append(summaryModeBtn, chatModeBtn);

  // 2. Search + Drafts-only row
  const filterRow = document.createElement("div");
  filterRow.className = "history-filter-row";

  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "history-search-input";
  searchInput.placeholder = t("ui.history.searchPlaceholder");
  searchInput.setAttribute("aria-label", t("ui.history.searchPlaceholder"));
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;

  const draftToggleBtn = document.createElement("button");
  draftToggleBtn.type = "button";
  draftToggleBtn.className = "btn btn-ghost btn-sm history-draft-toggle";
  draftToggleBtn.textContent = t("ui.history.filterDraftsOnly");
  draftToggleBtn.setAttribute("aria-pressed", "false");

  filterRow.append(searchInput, draftToggleBtn);

  // 3. Emotion multi-select chip strip
  const emotionFilterBar = document.createElement("div");
  emotionFilterBar.className = "history-emotion-filters";

  const emotionFilterButtons = new Map();
  for (const id of allEmotionIds) {
    const chipBtn = document.createElement("button");
    chipBtn.type = "button";
    chipBtn.className = "history-filter-chip";
    chipBtn.textContent = getEmotionLabel(id);
    chipBtn.setAttribute("aria-pressed", "false");

    chipBtn.addEventListener("click", () => {
      if (selectedEmotions.has(id)) {
        selectedEmotions.delete(id);
        chipBtn.classList.remove("is-active");
        chipBtn.setAttribute("aria-pressed", "false");
      } else {
        selectedEmotions.add(id);
        chipBtn.classList.add("is-active");
        chipBtn.setAttribute("aria-pressed", "true");
      }
      applyFiltersAndRender();
    });

    emotionFilterButtons.set(id, chipBtn);
    emotionFilterBar.appendChild(chipBtn);
  }

  controls.append(segmented, filterRow, emotionFilterBar);

  // List & Empty state & Load more
  const listEl = document.createElement("div");
  listEl.className = "history-list";

  const emptyEl = document.createElement("div");
  emptyEl.className = "history-empty";
  emptyEl.hidden = true;

  const emptyText = document.createElement("p");
  emptyText.className = "history-empty-text";
  emptyText.textContent = t("ui.history.empty");
  emptyEl.appendChild(emptyText);

  const loadMoreWrap = document.createElement("div");
  loadMoreWrap.className = "history-load-more-wrap";
  loadMoreWrap.hidden = true;

  const loadMoreBtn = document.createElement("button");
  loadMoreBtn.type = "button";
  loadMoreBtn.className = "btn btn-ghost history-load-more-btn";
  loadMoreBtn.textContent = t("ui.history.loadMore");
  loadMoreWrap.appendChild(loadMoreBtn);

  screen.append(controls, listEl, emptyEl, loadMoreWrap);
  container.appendChild(screen);

  function renderNextChunk() {
    const nextEnd = Math.min(renderedCount + PAGE_SIZE, filteredItems.length);
    const fragment = document.createDocumentFragment();

    for (let i = renderedCount; i < nextEnd; i += 1) {
      const card = createSessionCard(filteredItems[i].session, viewMode, lang);
      fragment.appendChild(card);
    }

    listEl.appendChild(fragment);
    renderedCount = nextEnd;

    const remaining = filteredItems.length - renderedCount;
    loadMoreWrap.hidden = remaining <= 0;
  }

  function applyFiltersAndRender() {
    const normalizedQuery = normalizeSearchText(searchQuery.trim());
    const hasEmotionFilter = selectedEmotions.size > 0;

    filteredItems = allItems.filter((item) => {
      // 1. Drafts-only filter
      if (draftsOnly && item.session.status !== "draft") {
        return false;
      }

      // 2. Emotion chip filter (multi-select, match ANY)
      if (hasEmotionFilter) {
        let matchedAny = false;
        for (const id of selectedEmotions) {
          if (item.emotionIds.has(id)) {
            matchedAny = true;
            break;
          }
        }
        if (!matchedAny) {
          return false;
        }
      }

      // 3. Keyword search (diacritic & case insensitive)
      if (normalizedQuery && !item.normalizedText.includes(normalizedQuery)) {
        return false;
      }

      return true;
    });

    listEl.replaceChildren();
    renderedCount = 0;

    if (filteredItems.length === 0) {
      emptyEl.hidden = false;
      loadMoreWrap.hidden = true;
      return;
    }

    emptyEl.hidden = true;
    renderNextChunk();
  }

  function setViewMode(nextMode) {
    if (viewMode === nextMode) return;
    viewMode = nextMode;

    const isSummary = viewMode === "summary";
    summaryModeBtn.classList.toggle("is-active", isSummary);
    summaryModeBtn.setAttribute("aria-pressed", String(isSummary));
    chatModeBtn.classList.toggle("is-active", !isSummary);
    chatModeBtn.setAttribute("aria-pressed", String(!isSummary));

    applyFiltersAndRender();
  }

  summaryModeBtn.addEventListener("click", () => setViewMode("summary"));
  chatModeBtn.addEventListener("click", () => setViewMode("chat"));

  draftToggleBtn.addEventListener("click", () => {
    draftsOnly = !draftsOnly;
    draftToggleBtn.classList.toggle("is-active", draftsOnly);
    draftToggleBtn.setAttribute("aria-pressed", String(draftsOnly));
    applyFiltersAndRender();
  });

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    if (searchTimer) {
      clearTimeout(searchTimer);
    }
    searchTimer = setTimeout(() => {
      searchTimer = null;
      if (isMounted) {
        applyFiltersAndRender();
      }
    }, SEARCH_DEBOUNCE_MS);
  });

  loadMoreBtn.addEventListener("click", () => {
    renderNextChunk();
  });

  async function loadSessions() {
    try {
      const sessions = await getAllSessions();
      if (!isMounted) return;
      allItems = prepareSessionItems(sessions);
      applyFiltersAndRender();
    } catch (err) {
      console.error("[history] Failed to load sessions:", err);
      if (isMounted && typeof showToast === "function") {
        showToast(t("ui.toast.dbOpenFailed"));
      }
    }
  }

  const handleSessionsUpdated = () => {
    if (isMounted) {
      loadSessions();
    }
  };

  window.addEventListener(SESSIONS_UPDATED_EVENT, handleSessionsUpdated);
  loadSessions();

  return function cleanupHistory() {
    isMounted = false;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    window.removeEventListener(SESSIONS_UPDATED_EVENT, handleSessionsUpdated);
  };
}

// ============================================================================
// DEBUG ONLY: Developer helper to seed fake sessions for performance testing.
// Usage in DevTools Console: await window.__seed(365)
// ============================================================================
const DEBUG_EMOTION_IDS = [
  "anxious",
  "drained",
  "frustrated",
  "overwhelmed",
  "sad",
  "lonely",
  "numb",
  "confused",
  "calm",
  "grateful",
  "proud",
  "excited",
  "content",
];

const DEBUG_FACT_SAMPLES = [
  "Hôm nay đi làm ca chiều khá đông khách nhưng xử lý đơn vẫn trôi chảy.",
  "Ngồi quán cà phê yên tĩnh học hết một bài ngữ pháp N4 mà không bị xao nhãng.",
  "Deadline bài nhóm dồn sát giờ nên cả buổi tối phải chạy nước rút.",
  "Trời mưa lớn lúc tan làm, kẹt xe gần nửa tiếng mới về tới nhà.",
  "Tự nấu bữa tối đơn giản rồi nghe nhạc một lúc thấy đầu óc nhẹ hẳn.",
  "Had a long shift today, feet hurt a bit, but managed to wrap up everything on time.",
  "Spent two quiet hours coding and finally fixed a stubborn layout bug.",
];

const DEBUG_EMOTION_SAMPLES = [
  "Hơi đuối một chút nhưng thấy nhẹ nhõm vì xong việc.",
  "Có lúc thấy hơi quá tải vì nhiều việc ập tới cùng lúc.",
  "Bình yên hơn hôm qua nhiều, không còn cảm giác vội vã.",
  "Felt a bit drained near the end, mostly just glad it is over.",
];

const DEBUG_QUESTION_SAMPLES = [
  "Mình đang kỳ vọng mọi thứ phải hoàn hảo ngay lập tức nên mới tự tạo áp lực.",
  "Nếu là bạn thân, mình sẽ bảo cứ nghỉ ngơi trước rồi mai giải quyết tiếp.",
  "Lần tới gặp chuyện tương tự mình sẽ chia nhỏ đầu việc ra thay vì ôm hết một lượt.",
  "Next time I want to pause for two minutes before reacting.",
];

const DEBUG_FREE_SAMPLES = [
  "Ghi thêm một dòng xả nhẹ: mai nhớ uống đủ nước và đi ngủ sớm hơn.",
  "Random late-night thought: listening to music really resets my mood.",
];

function pickRandomItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

async function debugSeedSessions(count = 30) {
  const safeCount = Math.max(1, Math.min(1000, Math.floor(Number(count) || 30)));
  const today = getJournalDate();
  const now = Date.now();
  const fakeSessions = [];

  for (let i = 1; i <= safeCount; i += 1) {
    const date = addDays(today, -i);
    const isDraft = Math.random() < 0.2;
    const skippedLayer3 = !isDraft && Math.random() < 0.15;

    const emotionCount = 1 + Math.floor(Math.random() * 3);
    const shuffledEmotions = [...DEBUG_EMOTION_IDS].sort(() => Math.random() - 0.5);
    const emotions = shuffledEmotions.slice(0, emotionCount).map((id) => ({
      id,
      intensity: 1 + Math.floor(Math.random() * 3),
    }));

    const baseTs = now - i * 86400000;
    const messages = [
      {
        id: `seed-${i}-m1`,
        sender: "bot",
        layer: "fact",
        text: "Hôm nay có chuyện gì ấn tượng nhất?",
        timestamp: baseTs,
      },
      {
        id: `seed-${i}-m2`,
        sender: "user",
        layer: "fact",
        text: `${pickRandomItem(DEBUG_FACT_SAMPLES)} (#${i})`,
        timestamp: baseTs + 30000,
      },
      {
        id: `seed-${i}-m3`,
        sender: "bot",
        layer: "emotion",
        text: "Lúc đó bạn cảm thấy thế nào?",
        timestamp: baseTs + 60000,
      },
      {
        id: `seed-${i}-m4`,
        sender: "user",
        layer: "emotion",
        text: pickRandomItem(DEBUG_EMOTION_SAMPLES),
        timestamp: baseTs + 90000,
      },
    ];

    if (!skippedLayer3) {
      messages.push({
        id: `seed-${i}-m5`,
        sender: "bot",
        layer: "question",
        text: "Cụ thể chi tiết nào đã kích hoạt cảm xúc đó?",
        timestamp: baseTs + 120000,
      });

      if (!isDraft) {
        messages.push({
          id: `seed-${i}-m6`,
          sender: "user",
          layer: "question",
          text: pickRandomItem(DEBUG_QUESTION_SAMPLES),
          timestamp: baseTs + 150000,
        });
      }
    }

    if (!isDraft && Math.random() < 0.3) {
      messages.push({
        id: `seed-${i}-m7`,
        sender: "user",
        layer: "free",
        text: pickRandomItem(DEBUG_FREE_SAMPLES),
        timestamp: baseTs + 240000,
      });
    }

    fakeSessions.push({
      id: `${date}-1`,
      schemaVersion: 1,
      date,
      status: isDraft ? "draft" : "completed",
      skippedLayer3,
      lang: "vi",
      currentLayer: isDraft ? "question" : "closed",
      emotions,
      messages,
      updatedAt: now + i,
    });
  }

  try {
    const result = await importSessions(fakeSessions);
    window.dispatchEvent(new CustomEvent(SESSIONS_UPDATED_EVENT));
    console.log(`[DEBUG __seed] Done:`, result);
    return result;
  } catch (err) {
    console.error("[DEBUG __seed] Failed to seed sessions:", err);
    throw err;
  }
}

// Register DEBUG helper on window
window.__seed = debugSeedSessions;