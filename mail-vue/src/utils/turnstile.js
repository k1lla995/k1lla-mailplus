let pending

// Load the third-party script only on pages that actually need a challenge.
export function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (!pending) {
    pending = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.onload = () => resolve(window.turnstile)
      script.onerror = () => {
        pending = null
        script.remove()
        reject(new Error('Turnstile unavailable'))
      }
      document.head.appendChild(script)
    })
  }
  return pending
}
