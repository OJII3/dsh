/** Browser tab ownership for one Models-page sign-in attempt. */

/**
 * Keeps the tab opened by the click that starts a sign-in separate from the
 * Host's attempt state. The tab is opened synchronously inside the click so a
 * popup blocker admits it, then navigated once the flow reports its
 * authorization page.
 */
export class SignInBrowserTab {
  private popup: Window | null = null
  private navigated = false

  /** Preopen a blank tab during the click; a blocked popup leaves the manual link. */
  begin(): void {
    this.dispose()
    this.popup = window.open('about:blank', '_blank')
    if (this.popup !== null) this.popup.opener = null
  }

  /**
   * Send the preopened tab to the authorization page the flow reported.
   * @param url - the page the human must open to continue.
   */
  open(url: string): void {
    if (this.navigated) return
    this.navigated = true
    if (this.popup !== null && !this.popup.closed) this.popup.location.replace(url)
  }

  /**
   * Close the owned tab unless a successful sign-in should leave its page open.
   * @param succeeded - whether the attempt completed successfully.
   */
  dispose(succeeded = false): void {
    if (!(succeeded && this.navigated)) this.popup?.close()
    this.popup = null
    this.navigated = false
  }
}
