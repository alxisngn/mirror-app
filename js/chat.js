import { createEmptySession, getSession, saveSession } from "./db.js";
import { formatDateForDisplay, getJournalDate } from "./dateutil.js";
import { getLang, getLangData, pickDaily, pickRandom, t } from "./i18n.js";

function createMessageId() {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function hasUserFactMessage(session) {
  return (
    Array.isArray(session?.messages) &&
    session.messages.some((msg) => msg.sender === "user" && msg.layer === "fact")
  );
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

  const actionsEl = document.createElement("div");
  actionsEl.className = "chat-actions";

  const hintBtn = document.createElement("button");
  hintBtn.type = "button";
  hintBtn.className = "btn btn-ghost btn-action";
  hintBtn.textContent = t("ui.chat.hintButton");

  const continueBtn = document.createElement("button");
  continueBtn.type = "button";
  continueBtn.className = "btn btn-primary btn-action";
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
  footerEl.append(actionsEl, composerEl);
  screenEl.append(messagesWrapEl, footerEl);
  container.appendChild(screenEl);

  function scrollToBottom() {
    window.requestAnimationFrame(() => {
      if (destroyed) return;
      messagesWrapEl.scrollTop = messagesWrapEl.scrollHeight;
    });
  }

  function updateControls() {
    const isEmpty = textareaEl.value.trim().length === 0;
    sendBtn.disabled = isEmpty || isSaving || !session;

    const inFactLayer = (session?.currentLayer || "fact") === "fact";
    actionsEl.hidden = !inFactLayer;
    hintBtn.disabled = isSaving || !session;
    continueBtn.disabled = isSaving || !hasUserFactMessage(session);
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
      session = await saveSession(session);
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
        session = await saveSession(session);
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

  function handleContinue() {
    if (!session || !hasUserFactMessage(session)) {
      return;
    }
    showToast("Layer 2 coming next");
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
    updateControls();
  })();

  return function cleanup() {
    destroyed = true;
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