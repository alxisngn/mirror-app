import { createEmptySession, getSession, saveSession } from "./db.js";
import { formatDateForDisplay, getJournalDate } from "./dateutil.js";
import {
  getEmotionTypes,
  getLang,
  getLangData,
  pickDaily,
  pickRandom,
  t,
} from "./i18n.js";

function createMessageId() {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function hasUserMessageInLayer(session, layer) {
  return (
    Array.isArray(session?.messages) &&
    session.messages.some((msg) => msg.sender === "user" && msg.layer === layer)
  );
}

function hasSelectedEmotion(session) {
  return Array.isArray(session?.emotions) && session.emotions.length > 0;
}

function cycleIntensity(current) {
  if (current === 2) return 3;
  if (current === 3) return 1;
  return 2;
}

function formatIntensityDots(intensity) {
  if (intensity === 3) return "●●●";
  if (intensity === 1) return "●○○";
  return "●●○";
}

function findLastHintIndex(session, hints) {
  if (!Array.isArray(session?.messages) || !Array.isArray(hints) || hints.length === 0) {
    return -1;
  }

  for (let i = session.messages.length - 1; i >= 0; i -= 1) {
    const msg = session.messages[i];
    if (msg.sender === "bot") {
      const idx = hints.indexOf(msg.text);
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

function autoResizeTextarea(textarea) {
  textarea.style.height = "auto";
  const computed = window.getComputedStyle(textarea);
  const maxHeight = parseFloat(computed.maxHeight) || 136;
  const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

export function mountChat(container, { showToast }) {
  let destroyed = false;
  let session = null;
  let isPersisted = false;
  let isSaving = false;
  let lastHintIndex = -1;
  let saveChain = Promise.resolve();

  container.replaceChildren();

  const screenEl = document.createElement("section");
  screenEl.className = "chat-screen";

  const messagesWrapEl = document.createElement("div");
  messagesWrapEl.className = "chat-messages";

  const dateBadgeEl = document.createElement("div");
  dateBadgeEl.className = "chat-date-badge";

  const chatListEl = document.createElement("div");
  chatListEl.className = "chat-list";

  messagesWrapEl.append(dateBadgeEl, chatListEl);

  const footerEl = document.createElement("div");
  footerEl.className = "chat-footer";

  const emotionPanelEl = document.createElement("div");
  emotionPanelEl.className = "emotion-panel";
  emotionPanelEl.hidden = true;

  const actionsEl = document.createElement("div");
  actionsEl.className = "chat-actions";

  const hintBtn = document.createElement("button");
  hintBtn.type = "button";
  hintBtn.className = "btn btn-ghost btn-action";
  hintBtn.textContent = t("ui.chat.hintButton");

  const continueBtn = document.createElement("button");
  continueBtn.type = "button";
  continueBtn.className = "btn btn-primary btn-action btn-continue";
  continueBtn.textContent = t("ui.chat.continue");
  continueBtn.disabled = true;

  actionsEl.append(hintBtn, continueBtn);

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
  sendBtn.disabled = true;

  composerEl.append(textareaEl, sendBtn);
  footerEl.append(emotionPanelEl, actionsEl, composerEl);
  screenEl.append(messagesWrapEl, footerEl);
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

  function buildEmotionGroup(emotionIds, emotionLabels, selectedMap, groupClass) {
    const groupEl = document.createElement("div");
    groupEl.className = `emotion-group ${groupClass}`;

    for (const id of emotionIds) {
      const label = emotionLabels[id] || id;
      const selected = selectedMap.get(id);

      const chipEl = document.createElement("div");
      chipEl.className = selected ? "emotion-chip is-selected" : "emotion-chip";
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

  function renderEmotionPanel() {
    const inEmotionLayer = (session?.currentLayer || "fact") === "emotion";
    emotionPanelEl.hidden = !inEmotionLayer;

    if (!inEmotionLayer || !session) {
      emotionPanelEl.replaceChildren();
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

    emotionPanelEl.replaceChildren(
      buildEmotionGroup(negativeIds, emotionLabels, selectedMap, "emotion-group-negative"),
      buildEmotionGroup(positiveIds, emotionLabels, selectedMap, "emotion-group-positive")
    );
  }

  function updateControls() {
    const isEmpty = textareaEl.value.trim().length === 0;
    sendBtn.disabled = isEmpty || isSaving || !session;

    const layer = session?.currentLayer || "fact";
    const inFactLayer = layer === "fact";
    const inEmotionLayer = layer === "emotion";

    emotionPanelEl.hidden = !inEmotionLayer;
    actionsEl.hidden = !(inFactLayer || inEmotionLayer);

    hintBtn.hidden = !inFactLayer;
    hintBtn.disabled = isSaving || !session;

    if (inFactLayer) {
      continueBtn.disabled = isSaving || !hasUserMessageInLayer(session, "fact");
    } else if (inEmotionLayer) {
      const canContinue =
        hasSelectedEmotion(session) || hasUserMessageInLayer(session, "emotion");
      continueBtn.disabled = isSaving || !canContinue;
    } else {
      continueBtn.disabled = true;
    }
  }

  function renderAllMessages() {
    chatListEl.replaceChildren();
    if (!session || !Array.isArray(session.messages)) {
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const msg of session.messages) {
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

  function toggleOrCycleEmotion(emotionId) {
    if (!session) return;
    if (!Array.isArray(session.emotions)) {
      session.emotions = [];
    }

    const existing = session.emotions.find((item) => item.id === emotionId);
    if (existing) {
      existing.intensity = cycleIntensity(existing.intensity);
    } else {
      session.emotions.push({ id: emotionId, intensity: 2 });
    }

    renderEmotionPanel();
    updateControls();
    queueEmotionSave();
  }

  function removeEmotion(emotionId) {
    if (!session || !Array.isArray(session.emotions)) return;

    const next = session.emotions.filter((item) => item.id !== emotionId);
    if (next.length === session.emotions.length) {
      return;
    }

    session.emotions = next;
    renderEmotionPanel();
    updateControls();
    queueEmotionSave();
  }

  function handleEmotionPanelClick(event) {
    if (!session || session.currentLayer !== "emotion") {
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
        toggleOrCycleEmotion(emotionId);
      }
    }
  }

  async function handleSend() {
    if (!session || isSaving) {
      return;
    }

    const text = textareaEl.value.trim();
    if (!text) {
      updateControls();
      return;
    }

    isSaving = true;
    updateControls();

    const userMessage = {
      id: createMessageId(),
      sender: "user",
      layer: session.currentLayer || "fact",
      text,
      timestamp: Date.now(),
    };

    session.messages.push(userMessage);
    session.status = session.status || "draft";
    session.currentLayer = session.currentLayer || "fact";
    session.lang = getLang();

    try {
      await saveChain.catch(() => {});
      const saved = await saveSession(session);
      session.updatedAt = saved.updatedAt;
      isPersisted = true;

      if (destroyed) return;

      textareaEl.value = "";
      autoResizeTextarea(textareaEl);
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
    if (!session || isSaving) {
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
        renderEmotionPanel();
        scrollToBottom();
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
      showToast("Layer 3 coming next");
    }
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

  emotionPanelEl.addEventListener("click", handleEmotionPanelClick);
  textareaEl.addEventListener("input", handleInput);
  textareaEl.addEventListener("focus", handleFocus);
  sendBtn.addEventListener("click", handleSend);
  hintBtn.addEventListener("click", handleHint);
  continueBtn.addEventListener("click", handleContinue);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", handleViewportResize);
  }

  (async function loadTodaySession() {
    const todayDate = getJournalDate();
    const sessionId = `${todayDate}-1`;
    dateBadgeEl.textContent = formatDateForDisplay(todayDate, getLang());

    let loaded = null;
    try {
      loaded = await getSession(sessionId);
    } catch (err) {
      console.error("[chat] Failed to load today's session:", err);
      showToast(t("ui.toast.dbOpenFailed"));
    }

    if (destroyed) {
      return;
    }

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
      session = createEmptySession(todayDate, getLang());
      isPersisted = false;
    }

    if (session.messages.length === 0) {
      const openers = getLangData()?.layer1_openers || [];
      const openerText = pickDaily(openers, todayDate);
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

    const hints = getLangData()?.layer1_hints || [];
    lastHintIndex = findLastHintIndex(session, hints);

    renderAllMessages();
    renderEmotionPanel();
    updateControls();
  })();

  return function cleanup() {
    destroyed = true;
    if (window.__debugEmotions === debugEmotions) {
      delete window.__debugEmotions;
    }
    emotionPanelEl.removeEventListener("click", handleEmotionPanelClick);
    textareaEl.removeEventListener("input", handleInput);
    textareaEl.removeEventListener("focus", handleFocus);
    sendBtn.removeEventListener("click", handleSend);
    hintBtn.removeEventListener("click", handleHint);
    continueBtn.removeEventListener("click", handleContinue);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", handleViewportResize);
    }
  };
}