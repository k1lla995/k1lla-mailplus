// Remove credentials and mailbox data persisted by versions before cookie sessions.
for (const key of ['token', 'email', 'writer']) {
  localStorage.removeItem(key)
}
const preferences = {
  'all-email-params': ['type', 'timeSort', 'status', 'searchType'],
  'user-params': ['num', 'size', 'timeSort', 'status'],
  setting: ['lang'],
  ui: ['accountShow', 'dark', 'themeMode']
}
for (const [key, fields] of Object.entries(preferences)) {
  const raw = localStorage.getItem(key)
  if (!raw) continue
  try {
    const saved = JSON.parse(raw)
    const cleaned = JSON.stringify(saved, fields)
    if (cleaned !== raw) localStorage.setItem(key, cleaned)
  } catch {
    localStorage.removeItem(key)
  }
}

const root = document.documentElement
const cachedPrimaryColor = localStorage.getItem('mailplus.primary-color')
if (/^#[0-9a-f]{6}$/i.test(cachedPrimaryColor || '')) {
  root.style.setProperty('--loading-primary', cachedPrimaryColor)
}

const uiStoreStr = localStorage.getItem('ui')
const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
let isDark = systemPrefersDark
if (uiStoreStr) {
  const uiStore = JSON.parse(uiStoreStr)
  const themeMode = ['light', 'dark', 'system'].includes(uiStore.themeMode)
    ? uiStore.themeMode
    : (uiStore.dark ? 'dark' : 'light')
  isDark = (themeMode === 'system'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : themeMode === 'dark')
}
root.setAttribute('class', isDark ? 'dark' : '');
const metaTag = document.getElementById('theme-color-meta');
const isMobile = !window.matchMedia("(pointer: fine) and (hover: hover)").matches;
metaTag.setAttribute('content', isDark ? (isMobile ? '#141414' : '#000000') : (isMobile ? '#FFFFFF' : '#F1F1F1'));

document.addEventListener('DOMContentLoaded', () => {
  const loadingPet = document.getElementById('loading-pet')
  if (loadingPet) {
    const moods = ['calm', 'wink', 'joy']
    loadingPet.dataset.mood = moods[Math.floor(Math.random() * moods.length)]
    loadingPet.style.setProperty('--pet-stagger', `-${(Math.random() * 0.8).toFixed(2)}s`)
  }
})
