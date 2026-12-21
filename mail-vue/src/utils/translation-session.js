import { computed, onScopeDispose, ref, watch } from 'vue'

export const translationLanguages = ['Chinese', 'English', 'Japanese', 'Korean', 'Spanish', 'French', 'German']

export function useTranslationSession(loadConfig, request, onError) {
  const visible = ref(false)
  const loading = ref(false)
  const result = ref(null)
  const language = ref('Chinese')
  const targetLanguage = computed({
    get: () => language.value,
    set(value) {
      if (value !== language.value) invalidate()
      language.value = value
    }
  })
  let controller
  let source

  function invalidate() {
    controller?.abort()
    controller = null
    loading.value = false
    result.value = null
  }

  watch(visible, open => {
    if (!open) {
      invalidate()
      source = null
    }
  }, { flush: 'sync' })
  onScopeDispose(invalidate)

  async function run(initial) {
    if (!visible.value || !source || loading.value) return
    invalidate()
    const current = new AbortController()
    controller = current
    loading.value = true
    const { signal } = current
    try {
      if (initial) {
        const config = await loadConfig(signal)
        if (signal.aborted) return
        if (!config.hasApiKey) {
          onError(null, 'translationNotConfigured')
          return
        }
        language.value = config.defaultTargetLanguage || 'Chinese'
      }
      const translation = await request({ ...source, targetLanguage: targetLanguage.value }, signal)
      if (!signal.aborted) result.value = translation
    } catch (error) {
      if (!signal.aborted) onError(error, 'translationFailed')
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  function open(payload) {
    invalidate()
    source = payload
    visible.value = true
    return run(true)
  }

  return { visible, loading, result, targetLanguage, open, translate: () => run(false) }
}
