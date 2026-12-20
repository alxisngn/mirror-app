import {
  createEmptySession,
  getAllSessions,
  getDraftSessions,
  getSession,
  saveSession,
} from "./db.js";
import { formatDateForDisplay, getJournalDate } from "./dateutil.js";
import {
  getEmotionTypes,
  getLang,
  getLangData,
  pickDaily,
  pickRandom,
  t,
} from "./i18n.js";
import { markDone } from "./api.js";
import {
  dismissBackupReminder,
  exportBackupData,
  shouldShowBackupReminder,
} from "./backup.js";

function createMessageId() {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function hasUserMessageInLayer(session, layer) {
  return (
    Array.isArray(session?.messages) &&
    session.messages.some((msg) => msg.sender === "user" && msg.layer === layer)
  );
}

function hasBotMessageInLayer(session, layer) {
  return (
    Array.isArray(session?.messages) &&
    session.messages.some((msg) => msg.sender === "bot" && msg.layer === layer)
  );
}

function hasSelectedEmotion(session) {
  return Array.isArray(session?.emotions) && session.emotions.length > 0;
}

function formatIntensityDots(intensity) {
  if (intensity === 3) return "●●●";
  if (intensity === 1) return "●○○";
  return "●●○";
}

function findLastMatchIndex(session, pool, layerFilter = null) {
  if (!Array.isArray(session?.messages) || !Array.isArray(pool) || pool.length === 0) {
    return -1;
  }

  for (let i = session.messages.length - 1; i >= 0; i -= 1) {
    const msg = session.messages[i];
    if (msg.sender === "bot" && (!layerFilter || msg.layer === layerFilter)) {
      const idx = pool.indexOf(msg.text);
      if (idx !== -1) {
        return idx;
      }
    }
  }

  return -1;
}

function createBubbleElement(message) {
  const bubble = document.createElement("div");
  bubble.className = `bubble ${message.sender === "user" ? "bubble-user" : "bubble-bot"}`;
  bubble.dataset.id = message.id || "";
  bubble.dataset.layer = message.layer || "fact";
  bubble.textContent = message.text;
  return bubble;
}

function createFreeDividerElement() {
  const divider = document.createElement("div");
  divider.className = "free-divider";
  divider.setAttribute("role", "separator");

  const label = document.createElement("span");
  label.className = "free-divider-label";
  label.textContent = t("ui.chat.freeDivider");

  divider.appendChild(label);
  return divider;
}

function autoResizeTextarea(textarea) {
  textarea.style.height = "auto";
  const computed = window.getComputedStyle(textarea);
  const maxHeight = parseFloat(computed.maxHeight) || 136;
  const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

function findLatestPastDraft(drafts, todayDate) {
  if (!Array.isArray(drafts) || drafts.length === 0) {
    return null;
  }

  const pastDrafts = drafts.filter(
    (item) =>
      item &&
      item.status === "draft" &&
      typeof item.date === "string" &&
      item.date < todayDate
  );

  if (pastDrafts.length === 0) {
    return null;
  }

  pastDrafts.sort((a, b) => {
    if (a.date !== b.date) {
      return a.date < b.date ? 1 : -1;
    }
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });

  return pastDrafts[0];
}

export function mountChat(container, { showToast, targetDate = null }) {
  let destroyed = false;
  let session = null;
  let pendingDraft = null;
  let backupReminder = { show: false, reason: null };
  let isPersisted = false;
  let isSaving = false;
  let isBackingUp = false;
  let isDraftClosed = false;
  let isFreeVenting = false;
  let hasRenderedFreeDivider = false;
  let isEmotionSheetOpen = false;
  let activeEmotionId = null;
  let lastHintIndex = -1;
  let lastQuestionIndex = -1;
  let saveChain = Promise.resolve();

  /* Drag state for Layer 2 bottom sheet */
  let sheetDragging = false;
  let sheetStartY = 0;
  let sheetOffsetY = 0;

  /* Drag state for Layer 3 slide-to-finish */
  let slideDragging = false;
  let slideStartX = 0;
  let slideMaxOffset = 0;
  let slideProgress = 0;

  container.replaceChildren();

  const screenEl = document.createElement("section");
  screenEl.className = "chat-screen";

  /* Draft reminder banner */
  const draftBannerEl = document.createElement("div");
  draftBannerEl.className = "draft-banner";
  draftBannerEl.hidden = true;

  const draftBannerTextEl = document.createElement("p");
  draftBannerTextEl.className = "draft-banner-text";
  draftBannerTextEl.textContent = t("ui.chat.draftBanner");

  const draftBannerActionsEl = document.createElement("div");
  draftBannerActionsEl.className = "draft-banner-actions";

  const draftOpenBtn = document.createElement("button");
  draftOpenBtn.type = "button";
  draftOpenBtn.className = "btn btn-primary btn-banner";
  draftOpenBtn.textContent = t("ui.chat.draftBannerAction");

  const draftDismissBtn = document.createElement("button");
  draftDismissBtn.type = "button";
  draftDismissBtn.className = "btn btn-link btn-banner-dismiss";
  draftDismissBtn.textContent = t("ui.chat.draftBannerDismiss");

  draftBannerActionsEl.append(draftOpenBtn, draftDismissBtn);
  draftBannerEl.append(draftBannerTextEl, draftBannerActionsEl);

  /* Backup reminder banner */
  const backupBannerEl = document.createElement("div");
  backupBannerEl.className = "draft-banner backup-banner";
  backupBannerEl.hidden = true;

  const backupBannerTextEl = document.createElement("p");
  backupBannerTextEl.className = "draft-banner-text";

  const backupBannerActionsEl = document.createElement("div");
  backupBannerActionsEl.className = "draft-banner-actions";

  const backupNowBtn = document.createElement("button");
  backupNowBtn.type = "button";
  backupNowBtn.className = "btn btn-primary btn-banner";
  backupNowBtn.textContent = t("ui.backup.reminderAction");

  const backupDismissBtn = document.createElement("button");
  backupDismissBtn.type = "button";
  backupDismissBtn.className = "btn btn-link btn-banner-dismiss";
  backupDismissBtn.textContent = t("ui.backup.reminderDismiss");

  backupBannerActionsEl.append(backupNowBtn, backupDismissBtn);
  backupBannerEl.append(backupBannerTextEl, backupBannerActionsEl);

  /* Messages area */
  const messagesWrapEl = document.createElement("div");
  messagesWrapEl.className = "chat-messages";

  const dateBadgeEl = document.createElement("div");
  dateBadgeEl.className = "chat-date-badge";

  const chatListEl = document.createElement("div");
  chatListEl.className = "chat-list";

  messagesWrapEl.append(dateBadgeEl, chatListEl);

  /* Footer area */
  const footerEl = document.createElement("div");
  footerEl.className = "chat-footer";

  /* Layer 1 subtle hint row */
  const layer1BarEl = document.createElement("div");
  layer1BarEl.className = "chat-actions";

  const hintBtn = document.createElement("button");
  hintBtn.type = "button";
  hintBtn.className = "btn btn-ghost btn-action btn-sm";
  hintBtn.textContent = t("ui.chat.hintButton");

  layer1BarEl.appendChild(hintBtn);

  /* Layer 2 compact bar (shown when sheet is minimized so user can type or reopen) */
  const layer2BarEl = document.createElement("div");
  layer2BarEl.className = "layer2-bar";
  layer2BarEl.hidden = true;

  const openSheetBtn = document.createElement("button");
  openSheetBtn.type = "button";
  openSheetBtn.className = "btn btn-ghost btn-action btn-sm emotion-summary-btn";
  openSheetBtn.textContent = t("ui.chat.emotionPickerButton");

  const layer2SkipBtn = document.createElement("button");
  layer2SkipBtn.type = "button";
  layer2SkipBtn.className = "btn btn-link btn-skip-link";
  layer2SkipBtn.textContent = t("ui.chat.skipLayer3Short");

  layer2BarEl.append(openSheetBtn, layer2SkipBtn);

  /* Layer 3 actions (Slide-to-finish + rotate question + save draft + skip) */
  const layer3ActionsEl = document.createElement("div");
  layer3ActionsEl.className = "layer3-actions";
  layer3ActionsEl.hidden = true;

  const slideTrackEl = document.createElement("div");
  slideTrackEl.className = "slide-finish";
  slideTrackEl.setAttribute("role", "slider");
  slideTrackEl.setAttribute("tabindex", "0");
  slideTrackEl.setAttribute("aria-valuemin", "0");
  slideTrackEl.setAttribute("aria-valuemax", "100");
  slideTrackEl.setAttribute("aria-valuenow", "0");
  slideTrackEl.setAttribute("aria-label", t("ui.chat.slideToFinish"));

  const slideFillEl = document.createElement("div");
  slideFillEl.className = "slide-finish-fill";

  const slideLabelEl = document.createElement("span");
  slideLabelEl.className = "slide-finish-label";
  slideLabelEl.textContent = t("ui.chat.slideToFinish");

  const slideThumbEl = document.createElement("div");
  slideThumbEl.className = "slide-finish-thumb";
  slideThumbEl.setAttribute("aria-hidden", "true");
  slideThumbEl.textContent = "→";

  slideTrackEl.append(slideFillEl, slideLabelEl, slideThumbEl);

  const layer3RowEl = document.createElement("div");
  layer3RowEl.className = "layer3-row";

  const anotherQuestionBtn = document.createElement("button");
  anotherQuestionBtn.type = "button";
  anotherQuestionBtn.className = "btn btn-ghost btn-action btn-sm";
  anotherQuestionBtn.textContent = t("ui.chat.anotherQuestion");

  const saveDraftBtn = document.createElement("button");
  saveDraftBtn.type = "button";
  saveDraftBtn.className = "btn btn-ghost btn-action btn-sm";
  saveDraftBtn.textContent = t("ui.chat.saveDraft");

  layer3RowEl.append(anotherQuestionBtn, saveDraftBtn);

  const layer3SubRowEl = document.createElement("div");
  layer3SubRowEl.className = "layer3-subrow";

  const skipLayer3Btn = document.createElement("button");
  skipLayer3Btn.type = "button";
  skipLayer3Btn.className = "btn btn-link btn-skip-link";
  skipLayer3Btn.textContent = t("ui.chat.skipLayer3");

  layer3SubRowEl.appendChild(skipLayer3Btn);
  layer3ActionsEl.append(slideTrackEl, layer3RowEl, layer3SubRowEl);

  /* Calm closing state */
  const closedBarEl = document.createElement("div");
  closedBarEl.className = "closed-bar";
  closedBarEl.hidden = true;

  const closedTitleEl = document.createElement("p");
  closedTitleEl.className = "closed-title";

  const writeMoreBtn = document.createElement("button");
  writeMoreBtn.type = "button";
  writeMoreBtn.className = "btn btn-ghost btn-action";
  writeMoreBtn.textContent = t("ui.chat.writeMore");

  const resumeDraftBtn = document.createElement("button");
  resumeDraftBtn.type = "button";
  resumeDraftBtn.className = "btn btn-ghost btn-action";
  resumeDraftBtn.textContent = t("ui.chat.draftBannerAction");

  closedBarEl.append(closedTitleEl, writeMoreBtn, resumeDraftBtn);

  /* Composer with morphing Send -> Continue button */
  const composerEl = document.createElement("div");
  composerEl.className = "composer";

  const textareaEl = document.createElement("textarea");
  textareaEl.className = "composer-input";
  textareaEl.rows = 1;
  textareaEl.placeholder = t("ui.chat.inputPlaceholder");
  textareaEl.setAttribute("aria-label", t("ui.chat.inputPlaceholder"));

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "btn btn-primary btn-send";
  sendBtn.textContent = t("ui.chat.send");
  sendBtn.dataset.mode = "send";
  sendBtn.disabled = true;

  composerEl.append(textareaEl, sendBtn);
  footerEl.append(
    layer1BarEl,
    layer2BarEl,
    layer3ActionsEl,
    closedBarEl,
    composerEl
  );

  /* Layer 2 Bottom Sheet Overlay */
  const sheetBackdropEl = document.createElement("div");
  sheetBackdropEl.className = "sheet-backdrop";
  sheetBackdropEl.hidden = true;

  const emotionSheetEl = document.createElement("div");
  emotionSheetEl.className = "emotion-sheet";
  emotionSheetEl.setAttribute("role", "dialog");
  emotionSheetEl.setAttribute("aria-modal", "true");
  emotionSheetEl.setAttribute("aria-label", t("ui.chat.emotionSheetTitle"));
  emotionSheetEl.hidden = true;

  const sheetGrabEl = document.createElement("div");
  sheetGrabEl.className = "sheet-grab-area";

  const sheetHandleEl = document.createElement("div");
  sheetHandleEl.className = "sheet-handle";
  sheetGrabEl.appendChild(sheetHandleEl);

  const sheetHeaderEl = document.createElement("div");
  sheetHeaderEl.className = "sheet-header";

  const sheetTitleEl = document.createElement("h2");
  sheetTitleEl.className = "sheet-title";
  sheetTitleEl.textContent = t("ui.chat.emotionSheetTitle");

  const typeInsteadBtn = document.createElement("button");
  typeInsteadBtn.type = "button";
  typeInsteadBtn.className = "btn btn-link sheet-close-link";
  typeInsteadBtn.textContent = t("ui.chat.typeInstead");

  sheetHeaderEl.append(sheetTitleEl, typeInsteadBtn);

  const sheetChipsEl = document.createElement("div");
  sheetChipsEl.className = "sheet-chips";

  /* Shared 1-2-3 intensity slider tray */
  const intensityTrayEl = document.createElement("div");
  intensityTrayEl.className = "intensity-tray";
  intensityTrayEl.hidden = true;

  const intensityHeaderEl = document.createElement("div");
  intensityHeaderEl.className = "intensity-header";

  const intensityLabelEl = document.createElement("span");
  intensityLabelEl.className = "intensity-label";

  const intensityDotsEl = document.createElement("span");
  intensityDotsEl.className = "intensity-dots";

  intensityHeaderEl.append(intensityLabelEl, intensityDotsEl);

  const intensitySliderEl = document.createElement("input");
  intensitySliderEl.type = "range";
  intensitySliderEl.className = "intensity-slider";
  intensitySliderEl.min = "1";
  intensitySliderEl.max = "3";
  intensitySliderEl.step = "1";
  intensitySliderEl.value = "2";

  const intensityTicksEl = document.createElement("div");
  intensityTicksEl.className = "intensity-ticks";

  const tickLevels = [
    { value: 1, key: "ui.chat.intensityLow" },
    { value: 2, key: "ui.chat.intensityMid" },
    { value: 3, key: "ui.chat.intensityHigh" },
  ];

  const tickButtons = tickLevels.map((item) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "intensity-tick-btn";
    btn.dataset.intensity = String(item.value);
    btn.textContent = t(item.key);
    intensityTicksEl.appendChild(btn);
    return btn;
  });

  intensityTrayEl.append(intensityHeaderEl, intensitySliderEl, intensityTicksEl);

  /* Sheet footer */
  const sheetFooterEl = document.createElement("div");
  sheetFooterEl.className = "sheet-footer";

  const sheetContinueBtn = document.createElement("button");
  sheetContinueBtn.type = "button";
  sheetContinueBtn.className = "btn btn-primary sheet-continue-btn";
  sheetContinueBtn.textContent = t("ui.chat.continue");
  sheetContinueBtn.disabled = true;

  const sheetSkipBtn = document.createElement("button");
  sheetSkipBtn.type = "button";
  sheetSkipBtn.className = "btn btn-link btn-skip-link";
  sheetSkipBtn.textContent = t("ui.chat.skipLayer3Short");

  sheetFooterEl.append(sheetContinueBtn, sheetSkipBtn);

  emotionSheetEl.append(
    sheetGrabEl,
    sheetHeaderEl,
    sheetChipsEl,
    intensityTrayEl,
    sheetFooterEl
  );

  screenEl.append(
    draftBannerEl,
    backupBannerEl,
    messagesWrapEl,
    footerEl,
    sheetBackdropEl,
    emotionSheetEl
  );
  container.appendChild(screenEl);

  function debugEmotions() {
    const list = Array.isArray(session?.emotions) ? session.emotions : [];
    console.log("[Mirror] session.emotions:", list);
    return list;
  }
  window.__debugEmotions = debugEmotions;

  function scrollToBottom() {
    window.requestAnimationFrame(() => {
      if (destroyed) return;
      messagesWrapEl.scrollTop = messagesWrapEl.scrollHeight;
    });
  }

  function renderDraftBanner() {
    draftBannerEl.hidden = !pendingDraft;
  }

  function renderBackupBanner() {
    if (!backupReminder.show) {
      backupBannerEl.hidden = true;
      return;
    }

    backupBannerTextEl.textContent =
      backupReminder.reason === "never"
        ? t("ui.backup.reminderBannerNever")
        : t("ui.backup.reminderBanner");
    backupNowBtn.disabled = isBackingUp;
    backupDismissBtn.disabled = isBackingUp;
    backupBannerEl.hidden = false;
  }

  function resetSlideFinish() {
    slideDragging = false;
    slideProgress = 0;
    slideTrackEl.classList.remove("is-dragging", "is-completing");
    slideThumbEl.style.transform = "translateX(0px)";
    slideFillEl.style.width = "0px";
    slideLabelEl.style.opacity = "1";
    slideLabelEl.textContent = t("ui.chat.slideToFinish");
    slideTrackEl.setAttribute("aria-valuenow", "0");
  }

  function openEmotionSheet() {
    if (!session || session.status === "completed" || session.currentLayer !== "emotion") {
      return;
    }
    textareaEl.blur();
    isEmotionSheetOpen = true;
    sheetOffsetY = 0;
    emotionSheetEl.style.transform = "";
    sheetBackdropEl.hidden = false;
    emotionSheetEl.hidden = false;
    renderEmotionSheet();
    window.requestAnimationFrame(() => {
      if (destroyed || !isEmotionSheetOpen) return;
      sheetBackdropEl.classList.add("is-open");
      emotionSheetEl.classList.add("is-open");
    });
  }

  function closeEmotionSheet() {
    if (!isEmotionSheetOpen && emotionSheetEl.hidden) {
      return;
    }
    isEmotionSheetOpen = false;
    sheetDragging = false;
    sheetOffsetY = 0;
    emotionSheetEl.classList.remove("is-dragging", "is-open");
    sheetBackdropEl.classList.remove("is-open");
    emotionSheetEl.style.transform = "";
    sheetBackdropEl.hidden = true;
    emotionSheetEl.hidden = true;
  }

  function renderEmotionSummaryButton() {
    if (!session || !Array.isArray(session.emotions) || session.emotions.length === 0) {
      openSheetBtn.textContent = t("ui.chat.emotionPickerButton");
      openSheetBtn.classList.remove("has-selection");
      return;
    }

    const emotionLabels = getLangData()?.emotions || {};
    const names = session.emotions.map((item) => emotionLabels[item.id] || item.id);
    const preview =
      names.length <= 2
        ? names.join(", ")
        : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
    openSheetBtn.textContent = preview;
    openSheetBtn.classList.add("has-selection");
  }

  function renderIntensityTray() {
    if (!session || !Array.isArray(session.emotions) || session.emotions.length === 0) {
      activeEmotionId = null;
      intensityTrayEl.hidden = true;
      return;
    }

    let active = session.emotions.find((item) => item.id === activeEmotionId);
    if (!active) {
      active = session.emotions[session.emotions.length - 1];
      activeEmotionId = active.id;
    }

    const emotionLabels = getLangData()?.emotions || {};
    const label = emotionLabels[active.id] || active.id;

    intensityTrayEl.hidden = false;
    intensityLabelEl.textContent = t("ui.chat.emotionIntensityLabel", { emotion: label });
    intensityDotsEl.textContent = formatIntensityDots(active.intensity);
    intensitySliderEl.value = String(active.intensity);
    intensitySliderEl.setAttribute(
      "aria-label",
      t("ui.chat.emotionIntensityLabel", { emotion: label })
    );

    for (const btn of tickButtons) {
      const val = Number(btn.dataset.intensity);
      btn.classList.toggle("is-active", val === active.intensity);
    }
  }

  function buildEmotionGroup(emotionIds, emotionLabels, selectedMap, groupClass) {
    const groupEl = document.createElement("div");
    groupEl.className = `emotion-group ${groupClass}`;

    for (const id of emotionIds) {
      const label = emotionLabels[id] || id;
      const selected = selectedMap.get(id);
      const isActive = Boolean(selected && id === activeEmotionId);

      const chipEl = document.createElement("div");
      chipEl.className = "emotion-chip";
      if (selected) chipEl.classList.add("is-selected");
      if (isActive) chipEl.classList.add("is-active-target");
      chipEl.dataset.emotionId = id;

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "emotion-chip-main";
      mainBtn.dataset.emotionId = id;
      mainBtn.setAttribute("aria-pressed", selected ? "true" : "false");

      const labelSpan = document.createElement("span");
      labelSpan.className = "emotion-chip-label";
      labelSpan.textContent = label;
      mainBtn.appendChild(labelSpan);

      if (selected) {
        const dotsSpan = document.createElement("span");
        dotsSpan.className = "emotion-dots";
        dotsSpan.textContent = formatIntensityDots(selected.intensity);
        mainBtn.appendChild(dotsSpan);
      }

      chipEl.appendChild(mainBtn);

      if (selected) {
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "emotion-chip-remove";
        removeBtn.dataset.emotionId = id;
        removeBtn.textContent = "×";
        removeBtn.setAttribute("aria-label", `${label} ×`);
        chipEl.appendChild(removeBtn);
      }

      groupEl.appendChild(chipEl);
    }

    return groupEl;
  }

  function renderEmotionSheet() {
    if (!session) {
      sheetChipsEl.replaceChildren();
      intensityTrayEl.hidden = true;
      return;
    }

    const emotionTypes = getEmotionTypes();
    const emotionLabels = getLangData()?.emotions || {};
    const negativeIds = [];
    const positiveIds = [];

    for (const [id, type] of Object.entries(emotionTypes)) {
      if (type === "positive") {
        positiveIds.push(id);
      } else {
        negativeIds.push(id);
      }
    }

    const selectedMap = new Map();
    if (Array.isArray(session.emotions)) {
      for (const item of session.emotions) {
        if (item && item.id) {
          selectedMap.set(item.id, item);
        }
      }
    }

    renderIntensityTray();

    sheetChipsEl.replaceChildren(
      buildEmotionGroup(negativeIds, emotionLabels, selectedMap, "emotion-group-negative"),
      buildEmotionGroup(positiveIds, emotionLabels, selectedMap, "emotion-group-positive")
    );

    const canContinue =
      hasSelectedEmotion(session) || hasUserMessageInLayer(session, "emotion");
    sheetContinueBtn.disabled = isSaving || !canContinue;
    sheetSkipBtn.disabled = isSaving;
  }

  function updateControls() {
    const isCompleted = session?.status === "completed";
    const isFreeMode = isCompleted && isFreeVenting;
    const isClosed = (isCompleted && !isFreeVenting) || isDraftClosed;
    const layer = session?.currentLayer || "fact";

    const inFactLayer = !isCompleted && !isDraftClosed && layer === "fact";
    const inEmotionLayer = !isCompleted && !isDraftClosed && layer === "emotion";
    const inQuestionLayer = !isCompleted && !isDraftClosed && layer === "question";

    if (!inEmotionLayer && isEmotionSheetOpen) {
      closeEmotionSheet();
    }

    layer1BarEl.hidden = !inFactLayer;
    layer2BarEl.hidden = !inEmotionLayer;
    layer3ActionsEl.hidden = !inQuestionLayer;
    composerEl.hidden = isClosed;
    closedBarEl.hidden = !isClosed;

    if (inEmotionLayer) {
      renderEmotionSummaryButton();
    }

    if (isClosed) {
      closedTitleEl.textContent = isCompleted
        ? t("ui.chat.closedTitle")
        : t("ui.chat.closedDraftTitle");
      writeMoreBtn.hidden = !isCompleted;
      resumeDraftBtn.hidden = isCompleted;
    }

    /* Morphing Send -> Continue button (never morphs in free venting mode) */
    const hasText = textareaEl.value.trim().length > 0;
    const canAdvanceFact = inFactLayer && hasUserMessageInLayer(session, "fact");
    const canAdvanceEmotion =
      inEmotionLayer &&
      (hasSelectedEmotion(session) || hasUserMessageInLayer(session, "emotion"));
    const shouldMorphToNext =
      !isFreeMode && !hasText && (canAdvanceFact || canAdvanceEmotion);

    if (shouldMorphToNext) {
      sendBtn.dataset.mode = "next";
      sendBtn.textContent = t("ui.chat.continue");
      sendBtn.classList.add("is-next");
      sendBtn.disabled = isSaving || !session;
    } else {
      sendBtn.dataset.mode = "send";
      sendBtn.textContent = t("ui.chat.send");
      sendBtn.classList.remove("is-next");
      sendBtn.disabled = !hasText || isSaving || !session || isClosed;
    }

    hintBtn.disabled = isSaving || !session;
    openSheetBtn.disabled = isSaving || !session;
    layer2SkipBtn.disabled = isSaving || !session;
    anotherQuestionBtn.disabled = isSaving || !session;
    saveDraftBtn.disabled = isSaving || !session;
    skipLayer3Btn.disabled = isSaving || !session;
    draftOpenBtn.disabled = isSaving;
    writeMoreBtn.disabled = isSaving || !session;

    if (isEmotionSheetOpen) {
      sheetContinueBtn.disabled = isSaving || !canAdvanceEmotion;
      sheetSkipBtn.disabled = isSaving;
    }
  }

  function renderAllMessages() {
    chatListEl.replaceChildren();
    hasRenderedFreeDivider = false;

    if (!session || !Array.isArray(session.messages)) {
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const msg of session.messages) {
      if (msg.layer === "free" && !hasRenderedFreeDivider) {
        fragment.appendChild(createFreeDividerElement());
        hasRenderedFreeDivider = true;
      }
      fragment.appendChild(createBubbleElement(msg));
    }
    chatListEl.appendChild(fragment);
    scrollToBottom();
  }

  function queueEmotionSave() {
    saveChain = saveChain
      .catch(() => {})
      .then(async () => {
        if (!session) return;
        try {
          session.lang = getLang();
          const saved = await saveSession(session);
          if (!destroyed && session) {
            session.updatedAt = saved.updatedAt;
            isPersisted = true;
          }
        } catch (err) {
          console.error("[chat] Failed to save emotions:", err);
          if (!destroyed) {
            showToast(t("ui.toast.dbOpenFailed"));
          }
        }
      });
    return saveChain;
  }

  function selectEmotion(emotionId) {
    if (!session || session.status === "completed") return;
    if (!Array.isArray(session.emotions)) {
      session.emotions = [];
    }

    const existing = session.emotions.find((item) => item.id === emotionId);
    if (!existing) {
      session.emotions.push({ id: emotionId, intensity: 2 });
      queueEmotionSave();
    }

    activeEmotionId = emotionId;
    renderEmotionSheet();
    updateControls();
  }

  function setActiveEmotionIntensity(level) {
    if (!session || session.status === "completed" || !activeEmotionId) return;
    const clamped = Math.min(3, Math.max(1, Number(level) || 2));
    const target = session.emotions?.find((item) => item.id === activeEmotionId);
    if (!target || target.intensity === clamped) {
      return;
    }

    target.intensity = clamped;
    renderEmotionSheet();
    queueEmotionSave();
  }

  function removeEmotion(emotionId) {
    if (!session || session.status === "completed" || !Array.isArray(session.emotions)) {
      return;
    }

    const next = session.emotions.filter((item) => item.id !== emotionId);
    if (next.length === session.emotions.length) {
      return;
    }

    session.emotions = next;
    if (activeEmotionId === emotionId) {
      activeEmotionId = next.length > 0 ? next[next.length - 1].id : null;
    }

    renderEmotionSheet();
    updateControls();
    queueEmotionSave();
  }

  function handleSheetChipsClick(event) {
    if (!session || session.currentLayer !== "emotion" || session.status === "completed") {
      return;
    }

    const removeBtn = event.target.closest(".emotion-chip-remove");
    if (removeBtn) {
      const emotionId = removeBtn.dataset.emotionId;
      if (emotionId) {
        removeEmotion(emotionId);
      }
      return;
    }

    const mainBtn = event.target.closest(".emotion-chip-main");
    if (mainBtn) {
      const emotionId = mainBtn.dataset.emotionId;
      if (emotionId) {
        selectEmotion(emotionId);
      }
    }
  }

  function handleIntensitySliderInput() {
    setActiveEmotionIntensity(Number(intensitySliderEl.value));
  }

  function handleIntensityTicksClick(event) {
    const btn = event.target.closest(".intensity-tick-btn");
    if (!btn) return;
    setActiveEmotionIntensity(Number(btn.dataset.intensity));
  }

  /* Bottom sheet swipe-down-to-dismiss handlers */
  function handleSheetPointerDown(event) {
    if (!isEmotionSheetOpen) return;
    sheetDragging = true;
    sheetStartY = event.clientY;
    sheetOffsetY = 0;
    emotionSheetEl.classList.add("is-dragging");
    if (typeof sheetGrabEl.setPointerCapture === "function") {
      sheetGrabEl.setPointerCapture(event.pointerId);
    }
  }

  function handleSheetPointerMove(event) {
    if (!sheetDragging) return;
    const dy = Math.max(0, event.clientY - sheetStartY);
    sheetOffsetY = dy;
    emotionSheetEl.style.transform = `translate(-50%, ${dy}px)`;
  }

  function handleSheetPointerEnd(event) {
    if (!sheetDragging) return;
    sheetDragging = false;
    emotionSheetEl.classList.remove("is-dragging");

    if (sheetOffsetY > 70 || (event.type === "pointerup" && sheetOffsetY < 6)) {
      closeEmotionSheet();
    } else {
      emotionSheetEl.style.transform = "";
    }
    sheetOffsetY = 0;
  }

  /* Layer 3 Slide-to-finish handlers */
  function handleSlidePointerDown(event) {
    if (!session || isSaving || session.status === "completed") {
      return;
    }
    if (session.currentLayer !== "question") {
      return;
    }

    const trackWidth = slideTrackEl.clientWidth;
    const thumbWidth = slideThumbEl.offsetWidth;
    slideMaxOffset = Math.max(1, trackWidth - thumbWidth - 8);
    slideDragging = true;
    slideStartX = event.clientX;
    slideProgress = 0;
    slideTrackEl.classList.add("is-dragging");

    if (typeof slideThumbEl.setPointerCapture === "function") {
      slideThumbEl.setPointerCapture(event.pointerId);
    }
  }

  function handleSlidePointerMove(event) {
    if (!slideDragging) return;
    const dx = Math.min(slideMaxOffset, Math.max(0, event.clientX - slideStartX));
    slideProgress = dx / slideMaxOffset;

    slideThumbEl.style.transform = `translateX(${dx}px)`;
    slideFillEl.style.width = `${dx + slideThumbEl.offsetWidth + 4}px`;
    slideLabelEl.style.opacity = String(Math.max(0, 1 - slideProgress * 1.4));
    slideTrackEl.setAttribute("aria-valuenow", String(Math.round(slideProgress * 100)));
  }

  function handleSlidePointerEnd(event) {
    if (!slideDragging) return;
    slideDragging = false;
    slideTrackEl.classList.remove("is-dragging");

    if (event.type === "pointerup" && slideProgress >= 0.8) {
      slideTrackEl.classList.add("is-completing");
      slideThumbEl.style.transform = `translateX(${slideMaxOffset}px)`;
      slideFillEl.style.width = "100%";
      slideLabelEl.style.opacity = "1";
      slideLabelEl.textContent = t("ui.chat.slideToFinishDone");
      slideTrackEl.setAttribute("aria-valuenow", "100");
      handleCompleteSession(false);
    } else {
      resetSlideFinish();
    }
  }

  function handleSlideKeyDown(event) {
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowRight") {
      event.preventDefault();
      handleCompleteSession(false);
    }
  }

  async function handleSend() {
    const isCompleted = session?.status === "completed";
    if (!session || isSaving || isDraftClosed || (isCompleted && !isFreeVenting)) {
      return;
    }

    const text = textareaEl.value.trim();
    if (!text) {
      updateControls();
      return;
    }

    isSaving = true;
    updateControls();

    const isFreeMessage = isCompleted && isFreeVenting;
    const userMessage = {
      id: createMessageId(),
      sender: "user",
      layer: isFreeMessage ? "free" : session.currentLayer || "fact",
      text,
      timestamp: Date.now(),
    };

    session.messages.push(userMessage);
    if (!isFreeMessage) {
      session.status = session.status || "draft";
      session.currentLayer = session.currentLayer || "fact";
    }
    session.lang = getLang();

    try {
      await saveChain.catch(() => {});
      const saved = await saveSession(session);
      session.updatedAt = saved.updatedAt;
      isPersisted = true;

      if (destroyed) return;

      textareaEl.value = "";
      autoResizeTextarea(textareaEl);

      if (isFreeMessage && !hasRenderedFreeDivider) {
        chatListEl.appendChild(createFreeDividerElement());
        hasRenderedFreeDivider = true;
      }

      chatListEl.appendChild(createBubbleElement(userMessage));
      scrollToBottom();
    } catch (err) {
      session.messages.pop();
      console.error("[chat] Failed to save user message:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    } finally {
      isSaving = false;
      if (!destroyed) {
        updateControls();
      }
    }
  }

  function handlePrimaryButtonClick() {
    if (sendBtn.dataset.mode === "next") {
      handleContinue();
    } else {
      handleSend();
    }
  }

  async function handleHint() {
    if (!session || isSaving) {
      return;
    }

    const hints = getLangData()?.layer1_hints || [];
    if (hints.length === 0) {
      return;
    }

    const hintText = pickRandom(hints, lastHintIndex);
    if (!hintText) {
      return;
    }

    lastHintIndex = hints.indexOf(hintText);

    const hintMessage = {
      id: createMessageId(),
      sender: "bot",
      layer: "fact",
      text: hintText,
      timestamp: Date.now(),
    };

    session.messages.push(hintMessage);
    chatListEl.appendChild(createBubbleElement(hintMessage));
    scrollToBottom();

    if (isPersisted) {
      isSaving = true;
      updateControls();
      try {
        await saveChain.catch(() => {});
        const saved = await saveSession(session);
        session.updatedAt = saved.updatedAt;
      } catch (err) {
        console.error("[chat] Failed to save hint message:", err);
        showToast(t("ui.toast.dbOpenFailed"));
      } finally {
        isSaving = false;
        if (!destroyed) {
          updateControls();
        }
      }
    }
  }

  async function handleContinue() {
    if (!session || isSaving || session.status === "completed") {
      return;
    }

    const layer = session.currentLayer || "fact";

    if (layer === "fact") {
      if (!hasUserMessageInLayer(session, "fact")) {
        return;
      }

      isSaving = true;
      updateControls();

      const prevLayer = session.currentLayer;
      const promptText = getLangData()?.layer2_prompt || "";
      const botMessage = promptText
        ? {
            id: createMessageId(),
            sender: "bot",
            layer: "emotion",
            text: promptText,
            timestamp: Date.now(),
          }
        : null;

      session.currentLayer = "emotion";
      session.lang = getLang();
      if (botMessage) {
        session.messages.push(botMessage);
      }

      try {
        await saveChain.catch(() => {});
        const saved = await saveSession(session);
        session.updatedAt = saved.updatedAt;
        isPersisted = true;

        if (destroyed) return;

        if (botMessage) {
          chatListEl.appendChild(createBubbleElement(botMessage));
        }
        scrollToBottom();
        openEmotionSheet();
      } catch (err) {
        session.currentLayer = prevLayer;
        if (botMessage) {
          session.messages.pop();
        }
        console.error("[chat] Failed to transition to Layer 2:", err);
        showToast(t("ui.toast.dbOpenFailed"));
      } finally {
        isSaving = false;
        if (!destroyed) {
          updateControls();
        }
      }
      return;
    }

    if (layer === "emotion") {
      const canContinue =
        hasSelectedEmotion(session) || hasUserMessageInLayer(session, "emotion");
      if (!canContinue) {
        return;
      }

      isSaving = true;
      updateControls();

      const prevLayer = session.currentLayer;
      const questions = getLangData()?.layer3_questions || [];
      const questionText =
        lastQuestionIndex !== -1
          ? pickRandom(questions, lastQuestionIndex)
          : pickDaily(questions, session.date);

      const botMessage = questionText
        ? {
            id: createMessageId(),
            sender: "bot",
            layer: "question",
            text: questionText,
            timestamp: Date.now(),
          }
        : null;

      session.currentLayer = "question";
      session.lang = getLang();
      if (botMessage) {
        session.messages.push(botMessage);
      }

      try {
        await saveChain.catch(() => {});
        const saved = await saveSession(session);
        session.updatedAt = saved.updatedAt;
        isPersisted = true;

        if (destroyed) return;

        closeEmotionSheet();
        resetSlideFinish();

        if (questionText) {
          lastQuestionIndex = questions.indexOf(questionText);
        }
        if (botMessage) {
          chatListEl.appendChild(createBubbleElement(botMessage));
        }
        scrollToBottom();
      } catch (err) {
        session.currentLayer = prevLayer;
        if (botMessage) {
          session.messages.pop();
        }
        console.error("[chat] Failed to transition to Layer 3:", err);
        showToast(t("ui.toast.dbOpenFailed"));
      } finally {
        isSaving = false;
        if (!destroyed) {
          updateControls();
        }
      }
    }
  }

  async function handleAnotherQuestion() {
    if (!session || isSaving || session.currentLayer !== "question") {
      return;
    }

    const questions = getLangData()?.layer3_questions || [];
    if (questions.length === 0) {
      return;
    }

    const nextText = pickRandom(questions, lastQuestionIndex);
    if (!nextText) {
      return;
    }

    const prevIndex = lastQuestionIndex;
    lastQuestionIndex = questions.indexOf(nextText);

    const botMessage = {
      id: createMessageId(),
      sender: "bot",
      layer: "question",
      text: nextText,
      timestamp: Date.now(),
    };

    isSaving = true;
    updateControls();

    session.messages.push(botMessage);
    session.lang = getLang();

    try {
      await saveChain.catch(() => {});
      const saved = await saveSession(session);
      session.updatedAt = saved.updatedAt;
      isPersisted = true;

      if (destroyed) return;

      chatListEl.appendChild(createBubbleElement(botMessage));
      scrollToBottom();
    } catch (err) {
      session.messages.pop();
      lastQuestionIndex = prevIndex;
      console.error("[chat] Failed to save another question:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    } finally {
      isSaving = false;
      if (!destroyed) {
        updateControls();
      }
    }
  }

  async function handleCompleteSession(skippedLayer3) {
    if (!session || isSaving || session.status === "completed") {
      return;
    }

    isSaving = true;
    updateControls();

    const prevStatus = session.status;
    const prevSkipped = session.skippedLayer3;

    const goodnights = getLangData()?.goodnight || [];
    const goodnightText = pickRandom(goodnights);
    const closingLayer =
      skippedLayer3 && session.currentLayer === "emotion" ? "emotion" : "question";

    const goodnightMessage = goodnightText
      ? {
          id: createMessageId(),
          sender: "bot",
          layer: closingLayer,
          text: goodnightText,
          timestamp: Date.now(),
        }
      : null;

    session.status = "completed";
    session.skippedLayer3 = Boolean(skippedLayer3);
    session.lang = getLang();
    if (goodnightMessage) {
      session.messages.push(goodnightMessage);
    }

    try {
      await saveChain.catch(() => {});
      const saved = await saveSession(session);
      session.updatedAt = saved.updatedAt;
      isPersisted = true;

      try {
        await markDone(session.date);
      } catch (apiErr) {
        console.error("[chat] markDone failed:", apiErr);
      }

      if (destroyed) return;

      closeEmotionSheet();
      resetSlideFinish();

      if (goodnightMessage) {
        chatListEl.appendChild(createBubbleElement(goodnightMessage));
      }
      isDraftClosed = false;
      isFreeVenting = false;
      textareaEl.blur();
      scrollToBottom();
      showToast(t("ui.toast.sessionCompleted"));
    } catch (err) {
      session.status = prevStatus;
      session.skippedLayer3 = prevSkipped;
      if (goodnightMessage) {
        session.messages.pop();
      }
      resetSlideFinish();
      console.error("[chat] Failed to complete session:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    } finally {
      isSaving = false;
      if (!destroyed) {
        updateControls();
      }
    }
  }

  async function handleSaveDraft() {
    if (!session || isSaving || session.status === "completed") {
      return;
    }

    isSaving = true;
    updateControls();

    session.status = "draft";
    session.skippedLayer3 = false;
    session.lang = getLang();

    try {
      await saveChain.catch(() => {});
      const saved = await saveSession(session);
      session.updatedAt = saved.updatedAt;
      isPersisted = true;

      if (destroyed) return;

      closeEmotionSheet();
      resetSlideFinish();
      isDraftClosed = true;
      textareaEl.blur();
      showToast(t("ui.toast.savedDraft"));
    } catch (err) {
      console.error("[chat] Failed to save draft:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    } finally {
      isSaving = false;
      if (!destroyed) {
        updateControls();
      }
    }
  }

  async function handleOpenPendingDraft() {
    if (!pendingDraft || isSaving) {
      return;
    }

    isSaving = true;
    updateControls();

    const target = pendingDraft;
    if (!Array.isArray(target.messages)) {
      target.messages = [];
    }
    if (!Array.isArray(target.emotions)) {
      target.emotions = [];
    }

    const prevLayer = target.currentLayer;
    target.currentLayer = "question";
    target.lang = getLang();

    const questions = getLangData()?.layer3_questions || [];
    let addedQuestion = null;

    if (!hasBotMessageInLayer(target, "question")) {
      const questionText = pickDaily(questions, target.date);
      if (questionText) {
        addedQuestion = {
          id: createMessageId(),
          sender: "bot",
          layer: "question",
          text: questionText,
          timestamp: Date.now(),
        };
        target.messages.push(addedQuestion);
      }
    }

    try {
      await saveChain.catch(() => {});
      const saved = await saveSession(target);
      target.updatedAt = saved.updatedAt;

      if (destroyed) return;

      closeEmotionSheet();
      resetSlideFinish();
      session = target;
      pendingDraft = null;
      isPersisted = true;
      isDraftClosed = false;
      isFreeVenting = false;

      dateBadgeEl.textContent = formatDateForDisplay(session.date, getLang());
      lastHintIndex = findLastMatchIndex(session, getLangData()?.layer1_hints || [], "fact");
      lastQuestionIndex = findLastMatchIndex(session, questions, "question");

      renderDraftBanner();
      renderAllMessages();
    } catch (err) {
      target.currentLayer = prevLayer;
      if (addedQuestion) {
        target.messages.pop();
      }
      console.error("[chat] Failed to open past draft:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    } finally {
      isSaving = false;
      if (!destroyed) {
        updateControls();
      }
    }
  }

  function handleDismissDraftBanner() {
    pendingDraft = null;
    renderDraftBanner();
  }

  async function handleBackupNowClick() {
    if (isBackingUp) {
      return;
    }

    isBackingUp = true;
    renderBackupBanner();

    try {
      const result = await exportBackupData();
      if (destroyed) return;
      if (result.status !== "cancelled") {
        backupReminder = { show: false, reason: null };
        showToast(t("ui.toast.exported"));
      }
    } catch (err) {
      console.error("[chat] Backup export from banner failed:", err);
      if (!destroyed) {
        showToast(t("ui.toast.exportFailed"));
      }
    } finally {
      isBackingUp = false;
      if (!destroyed) {
        renderBackupBanner();
      }
    }
  }

  function handleDismissBackupBanner() {
    dismissBackupReminder();
    backupReminder = { show: false, reason: null };
    renderBackupBanner();
  }

  function handleResumeDraft() {
    if (!session || session.status === "completed") {
      return;
    }
    isDraftClosed = false;
    resetSlideFinish();
    updateControls();
    scrollToBottom();
  }

  function handleWriteMore() {
    if (!session || session.status !== "completed" || isSaving) {
      return;
    }
    isFreeVenting = true;
    updateControls();
    textareaEl.focus();
    scrollToBottom();
  }

  function handleSkipClick() {
    handleCompleteSession(true);
  }

  function handleTypeInstead() {
    closeEmotionSheet();
    textareaEl.focus();
  }

  function handleInput() {
    autoResizeTextarea(textareaEl);
    updateControls();
  }

  function handleFocus() {
    scrollToBottom();
  }

  function handleViewportResize() {
    if (document.activeElement === textareaEl) {
      scrollToBottom();
    }
  }

  draftOpenBtn.addEventListener("click", handleOpenPendingDraft);
  draftDismissBtn.addEventListener("click", handleDismissDraftBanner);
  backupNowBtn.addEventListener("click", handleBackupNowClick);
  backupDismissBtn.addEventListener("click", handleDismissBackupBanner);
  textareaEl.addEventListener("input", handleInput);
  textareaEl.addEventListener("focus", handleFocus);
  sendBtn.addEventListener("click", handlePrimaryButtonClick);
  hintBtn.addEventListener("click", handleHint);
  openSheetBtn.addEventListener("click", openEmotionSheet);
  layer2SkipBtn.addEventListener("click", handleSkipClick);
  anotherQuestionBtn.addEventListener("click", handleAnotherQuestion);
  saveDraftBtn.addEventListener("click", handleSaveDraft);
  skipLayer3Btn.addEventListener("click", handleSkipClick);
  writeMoreBtn.addEventListener("click", handleWriteMore);
  resumeDraftBtn.addEventListener("click", handleResumeDraft);

  sheetBackdropEl.addEventListener("click", closeEmotionSheet);
  typeInsteadBtn.addEventListener("click", handleTypeInstead);
  sheetChipsEl.addEventListener("click", handleSheetChipsClick);
  intensitySliderEl.addEventListener("input", handleIntensitySliderInput);
  intensityTicksEl.addEventListener("click", handleIntensityTicksClick);
  sheetContinueBtn.addEventListener("click", handleContinue);
  sheetSkipBtn.addEventListener("click", handleSkipClick);

  sheetGrabEl.addEventListener("pointerdown", handleSheetPointerDown);
  sheetGrabEl.addEventListener("pointermove", handleSheetPointerMove);
  sheetGrabEl.addEventListener("pointerup", handleSheetPointerEnd);
  sheetGrabEl.addEventListener("pointercancel", handleSheetPointerEnd);

  slideThumbEl.addEventListener("pointerdown", handleSlidePointerDown);
  slideThumbEl.addEventListener("pointermove", handleSlidePointerMove);
  slideThumbEl.addEventListener("pointerup", handleSlidePointerEnd);
  slideThumbEl.addEventListener("pointercancel", handleSlidePointerEnd);
  slideTrackEl.addEventListener("keydown", handleSlideKeyDown);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", handleViewportResize);
  }

  (async function loadInitialState() {
    const todayDate = getJournalDate();
    const activeDate = targetDate || todayDate;
    const sessionId = `${activeDate}-1`;
    dateBadgeEl.textContent = formatDateForDisplay(activeDate, getLang());

    let loaded = null;
    let drafts = [];
    let allSessions = [];

    try {
      if (targetDate) {
        loaded = await getSession(sessionId);
      } else {
        [loaded, drafts, allSessions] = await Promise.all([
          getSession(sessionId),
          getDraftSessions(),
          getAllSessions(),
        ]);
      }
    } catch (err) {
      console.error("[chat] Failed to load session data:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    }

    if (destroyed) {
      return;
    }

    pendingDraft = targetDate ? null : findLatestPastDraft(drafts, todayDate);
    renderDraftBanner();

    backupReminder = targetDate
      ? { show: false, reason: null }
      : shouldShowBackupReminder(allSessions, todayDate);
    renderBackupBanner();

    if (loaded) {
      session = loaded;
      isPersisted = true;
      if (!session.currentLayer) {
        session.currentLayer = "fact";
      }
      if (!Array.isArray(session.messages)) {
        session.messages = [];
      }
      if (!Array.isArray(session.emotions)) {
        session.emotions = [];
      }
    } else {
      session = createEmptySession(activeDate, getLang());
      isPersisted = false;
    }

    isFreeVenting = false;
    isDraftClosed = false;

    if (session.messages.length === 0) {
      const openers = getLangData()?.layer1_openers || [];
      const openerText = pickDaily(openers, activeDate);
      if (openerText) {
        session.messages.push({
          id: createMessageId(),
          sender: "bot",
          layer: "fact",
          text: openerText,
          timestamp: Date.now(),
        });
      }
    }

    const langData = getLangData();
    lastHintIndex = findLastMatchIndex(session, langData?.layer1_hints || [], "fact");
    lastQuestionIndex = findLastMatchIndex(
      session,
      langData?.layer3_questions || [],
      "question"
    );

    if (session.emotions.length > 0) {
      activeEmotionId = session.emotions[session.emotions.length - 1].id;
    }

    renderAllMessages();
    resetSlideFinish();
    updateControls();

    if (
      session.status !== "completed" &&
      session.currentLayer === "emotion" &&
      !hasSelectedEmotion(session)
    ) {
      openEmotionSheet();
    }
  })();

  return function cleanup() {
    destroyed = true;
    if (window.__debugEmotions === debugEmotions) {
      delete window.__debugEmotions;
    }
    draftOpenBtn.removeEventListener("click", handleOpenPendingDraft);
    draftDismissBtn.removeEventListener("click", handleDismissDraftBanner);
    backupNowBtn.removeEventListener("click", handleBackupNowClick);
    backupDismissBtn.removeEventListener("click", handleDismissBackupBanner);
    textareaEl.removeEventListener("input", handleInput);
    textareaEl.removeEventListener("focus", handleFocus);
    sendBtn.removeEventListener("click", handlePrimaryButtonClick);
    hintBtn.removeEventListener("click", handleHint);
    openSheetBtn.removeEventListener("click", openEmotionSheet);
    layer2SkipBtn.removeEventListener("click", handleSkipClick);
    anotherQuestionBtn.removeEventListener("click", handleAnotherQuestion);
    saveDraftBtn.removeEventListener("click", handleSaveDraft);
    skipLayer3Btn.removeEventListener("click", handleSkipClick);
    writeMoreBtn.removeEventListener("click", handleWriteMore);
    resumeDraftBtn.removeEventListener("click", handleResumeDraft);

    sheetBackdropEl.removeEventListener("click", closeEmotionSheet);
    typeInsteadBtn.removeEventListener("click", handleTypeInstead);
    sheetChipsEl.removeEventListener("click", handleSheetChipsClick);
    intensitySliderEl.removeEventListener("input", handleIntensitySliderInput);
    intensityTicksEl.removeEventListener("click", handleIntensityTicksClick);
    sheetContinueBtn.removeEventListener("click", handleContinue);
    sheetSkipBtn.removeEventListener("click", handleSkipClick);

    sheetGrabEl.removeEventListener("pointerdown", handleSheetPointerDown);
    sheetGrabEl.removeEventListener("pointermove", handleSheetPointerMove);
    sheetGrabEl.removeEventListener("pointerup", handleSheetPointerEnd);
    sheetGrabEl.removeEventListener("pointercancel", handleSheetPointerEnd);

    slideThumbEl.removeEventListener("pointerdown", handleSlidePointerDown);
    slideThumbEl.removeEventListener("pointermove", handleSlidePointerMove);
    slideThumbEl.removeEventListener("pointerup", handleSlidePointerEnd);
    slideThumbEl.removeEventListener("pointercancel", handleSlidePointerEnd);
    slideTrackEl.removeEventListener("keydown", handleSlideKeyDown);

    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", handleViewportResize);
    }
  };
}