import http from '@/axios/index.js';

export function translationConfig(signal) {
  return http.get('/translation/config', { noMsg: true, signal });
}

export function translationSaveConfig(config) {
	return http.put('/translation/config', config, { noMsg: true });
}

export function translationModels(config) {
	return http.post('/translation/models', config, { noMsg: true, timeout: 30 * 1000 });
}

export function translationTranslate(payload, signal) {
  return http.post('/translation/translate', payload, { noMsg: true, signal, timeout: 120 * 1000 });
}
