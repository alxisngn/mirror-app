const LANG_STORAGE_KEY = "mirror_lang";
const SUPPORTED_LANGS = ["vi", "en"];

let contentData = null;
let currentLang = "vi";

function readStoredLang() {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved && SUPPORTED_LANGS.includes(saved)) {
      return saved;
    }
  } catch (err) {
    console.error("[i18n] Could not read language from localStorage:", err);
  }
  return "vi";
}

function writeStoredLang(lang) {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch (err) {
    console.error("[i18n] Could not save language to localStorage:", err);
  }
}

export async function loadContent() {
  currentLang = readStoredLang();
  document.documentElement.lang = currentLang;

  if (contentData) {
    return contentData;
  }

  const response = await fetch("./content.json");
  if (!response.ok) {
    throw new Error(`Failed to fetch content.json (status ${response.status})`);
  }

  const parsed = await response.json();
  if (!parsed || !parsed.vi || !parsed.en) {
    throw new Error("Invalid content.json structure");
  }

  contentData = parsed;
  return contentData;
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) {
    console.error("[i18n] Unsupported language:", lang);
    return currentLang;
  }
  currentLang = lang;
  writeStoredLang(lang);
  document.documentElement.lang = lang;
  return currentLang;
}

function resolvePath(obj, path) {
  if (!obj || typeof path !== "string") {
    return undefined;
  }
  return path.split(".").reduce((acc, part) => {
    if (acc && Object.prototype.hasOwnProperty.call(acc, part)) {
      return acc[part];
    }
    return undefined;
  }, obj);
}

export function t(path, params = null) {
  if (!contentData) {
    return path;
  }

  const langBundle = contentData[currentLang] || contentData.vi;
  let value = resolvePath(langBundle, path);

  if (value === undefined) {
    value = resolvePath(langBundle.ui, path);
  }

  if (typeof value !== "string") {
    return path;
  }

  if (params && typeof params === "object") {
    return value.replace(/\{(\w+)\}/g, (match, key) => {
      return Object.prototype.hasOwnProperty.call(params, key)
        ? String(params[key])
        : match;
    });
  }

  return value;
}

export function getLangData(lang = currentLang) {
  if (!contentData) {
    return null;
  }
  return contentData[lang] || contentData.vi;
}

export function getEmotionTypes() {
  if (!contentData || !contentData.emotionTypes) {
    return {};
  }
  return contentData.emotionTypes;
}

export function pickDaily(list, dateStr) {
  if (!Array.isArray(list) || list.length === 0) {
    return "";
  }

  let seed = 0;
  const match = typeof dateStr === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);

  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    seed = Math.floor(Date.UTC(year, month - 1, day) / 86400000);
  } else {
    const str = String(dateStr || "");
    for (let i = 0; i < str.length; i += 1) {
      seed = (seed * 31 + str.charCodeAt(i)) >>> 0;
    }
  }

  const index = ((seed % list.length) + list.length) % list.length;
  return list[index];
}

export function pickRandom(list, excludeIndex = -1) {
  if (!Array.isArray(list) || list.length === 0) {
    return "";
  }
  if (list.length === 1) {
    return list[0];
  }

  const validExclude =
    Number.isInteger(excludeIndex) && excludeIndex >= 0 && excludeIndex < list.length;

  let index = Math.floor(Math.random() * list.length);
  if (validExclude && index === excludeIndex) {
    index = (index + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length;
  }

  return list[index];
}