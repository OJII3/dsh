/**
 * Register the Web app's service worker for the offline page and cached
 * content-hashed assets. Registration is optional: a deployment without a
 * secure context or a served worker keeps the online-only page.
 * @param environment - Browser environment; defaults to the current document.
 */
export function registerServiceWorker(
  environment: { readonly navigator: Navigator; readonly baseURI: string } = {
    navigator: globalThis.navigator,
    baseURI: document.baseURI,
  },
): void {
  if (!('serviceWorker' in environment.navigator)) return
  const script = new URL('sw.js', environment.baseURI)
  const scope = new URL('./', environment.baseURI)
  void environment.navigator.serviceWorker.register(script, { scope: scope.href }).catch((_registrationError: unknown) => {
    // The offline page is progressive enhancement; an unsupported or refused deployment still boots online.
  })
}
