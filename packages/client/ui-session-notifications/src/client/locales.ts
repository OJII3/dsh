/** Copy owned by the Session notifications plugin. */
import { NOTIFICATION_EVENT_COPY } from '../locales/notification.ts'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'settings.title': '会话通知',
  'settings.description': '回合结束时，或会话需要你输入时，通知此设备。后台通知需要 Host 正在运行。',
  'settings.blocked': '此站点已在浏览器设置中阻止通知。请在浏览器设置中允许后重试。',
  'settings.failed': '无法启用通知，请重试。',
  'settings.push.active': '已在此设备上启用后台通知。',
  'settings.push.error': '后台通知暂时不可用。此页面打开时仍会继续通知，此设备会自动重试。',
  'settings.push.install': '在 iPhone 和 iPad（iOS 16.4 或更高版本）上，请将 DeepSeek Harness 添加到主屏幕，以便在应用关闭时接收通知。',
  ...NOTIFICATION_EVENT_COPY.zh,
} satisfies Record<string, string>

/** The notification namespace key union. */
export type SessionNotificationsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'settings.title': 'Session notifications',
  'settings.description': 'Notify this device when a turn finishes or a Session needs your input. Background notifications require the Host to be running.',
  'settings.blocked': 'Notifications are blocked for this site in your browser settings. Allow them there, then try again.',
  'settings.failed': 'Could not enable notifications. Try again.',
  'settings.push.active': 'Background notifications are active on this device.',
  'settings.push.error': 'Background notifications are temporarily unavailable. Notifications continue while this page is open, and this device will retry automatically.',
  'settings.push.install': 'On iPhone and iPad (iOS 16.4 or later), add DeepSeek Harness to the Home Screen to receive notifications while the app is closed.',
  ...NOTIFICATION_EVENT_COPY.en,
} satisfies Record<SessionNotificationsKey, string>

/** Japanese dictionary, checked complete against the zh key set. */
export const ja = {
  'settings.title': 'セッション通知',
  'settings.description': 'ターンの終了時、またはセッションが入力を必要とするときに、このデバイスへ通知します。バックグラウンド通知には Host が実行中である必要があります。',
  'settings.blocked': 'このサイトの通知はブラウザの設定でブロックされています。ブラウザの設定で許可してから、もう一度お試しください。',
  'settings.failed': '通知を有効にできませんでした。もう一度お試しください。',
  'settings.push.active': 'このデバイスでバックグラウンド通知が有効です。',
  'settings.push.error': 'バックグラウンド通知は一時的に利用できません。このページを開いている間は通知を続け、このデバイスは自動的に再試行します。',
  'settings.push.install': 'iPhone と iPad（iOS 16.4 以降）では、アプリを閉じている間も通知を受け取るために DeepSeek Harness をホーム画面に追加してください。',
  ...NOTIFICATION_EVENT_COPY.ja,
} satisfies Record<SessionNotificationsKey, string>

/** Spanish dictionary, checked complete against the zh key set. */
export const es = {
  'settings.title': 'Notificaciones de sesión',
  'settings.description': 'Avisa a este dispositivo cuando termine un turno o una sesión necesite tu entrada. Las notificaciones en segundo plano requieren que el Host esté en ejecución.',
  'settings.blocked': 'Las notificaciones están bloqueadas para este sitio en la configuración del navegador. Permítelas allí y vuelve a intentarlo.',
  'settings.failed': 'No se pudieron activar las notificaciones. Inténtalo de nuevo.',
  'settings.push.active': 'Las notificaciones en segundo plano están activas en este dispositivo.',
  'settings.push.error': 'Las notificaciones en segundo plano no están disponibles temporalmente. Las notificaciones continúan mientras esta página está abierta y este dispositivo volverá a intentarlo automáticamente.',
  'settings.push.install': 'En iPhone y iPad (iOS 16.4 o posterior), añade DeepSeek Harness a la pantalla de inicio para recibir notificaciones con la aplicación cerrada.',
  ...NOTIFICATION_EVENT_COPY.es,
} satisfies Record<SessionNotificationsKey, string>

/** French dictionary, checked complete against the zh key set. */
export const fr = {
  'settings.title': 'Notifications de session',
  'settings.description': 'Signaler sur cet appareil lorsqu’un tour se termine ou qu’une session attend votre saisie. Les notifications en arrière-plan nécessitent que le Host soit en cours d’exécution.',
  'settings.blocked': 'Les notifications sont bloquées pour ce site dans les paramètres du navigateur. Autorisez-les, puis réessayez.',
  'settings.failed': 'Impossible d’activer les notifications. Réessayez.',
  'settings.push.active': 'Les notifications en arrière-plan sont actives sur cet appareil.',
  'settings.push.error': 'Les notifications en arrière-plan sont temporairement indisponibles. Les notifications continuent tant que cette page est ouverte et cet appareil réessaiera automatiquement.',
  'settings.push.install': 'Sur iPhone et iPad (iOS 16.4 ou ultérieur), ajoutez DeepSeek Harness à l’écran d’accueil pour recevoir des notifications lorsque l’application est fermée.',
  ...NOTIFICATION_EVENT_COPY.fr,
} satisfies Record<SessionNotificationsKey, string>

/** German dictionary, checked complete against the zh key set. */
export const de = {
  'settings.title': 'Sitzungsbenachrichtigungen',
  'settings.description': 'Benachrichtige dieses Gerät, wenn ein Durchlauf endet oder eine Sitzung deine Eingabe braucht. Hintergrundbenachrichtigungen erfordern einen laufenden Host.',
  'settings.blocked': 'Benachrichtigungen sind für diese Website in den Browsereinstellungen blockiert. Erlaube sie dort und versuche es erneut.',
  'settings.failed': 'Benachrichtigungen konnten nicht aktiviert werden. Versuche es erneut.',
  'settings.push.active': 'Hintergrundbenachrichtigungen sind auf diesem Gerät aktiv.',
  'settings.push.error': 'Hintergrundbenachrichtigungen sind vorübergehend nicht verfügbar. Solange diese Seite geöffnet ist, werden weiterhin Benachrichtigungen angezeigt, und dieses Gerät versucht es automatisch erneut.',
  'settings.push.install': 'Füge DeepSeek Harness auf iPhone und iPad (iOS 16.4 oder neuer) zum Home-Bildschirm hinzu, um Benachrichtigungen bei geschlossener App zu erhalten.',
  ...NOTIFICATION_EVENT_COPY.de,
} satisfies Record<SessionNotificationsKey, string>

/** Russian dictionary, checked complete against the zh key set. */
export const ru = {
  'settings.title': 'Уведомления сеансов',
  'settings.description': 'Уведомлять это устройство, когда раунд завершается или сеансу нужен ваш ввод. Фоновые уведомления требуют запущенного Host.',
  'settings.blocked': 'Уведомления для этого сайта заблокированы в настройках браузера. Разрешите их там и повторите попытку.',
  'settings.failed': 'Не удалось включить уведомления. Попробуйте ещё раз.',
  'settings.push.active': 'Фоновые уведомления на этом устройстве включены.',
  'settings.push.error': 'Фоновые уведомления временно недоступны. Пока эта страница открыта, уведомления продолжают приходить, а устройство повторит попытку автоматически.',
  'settings.push.install': 'На iPhone и iPad (iOS 16.4 или новее) добавьте DeepSeek Harness на экран «Домой», чтобы получать уведомления при закрытом приложении.',
  ...NOTIFICATION_EVENT_COPY.ru,
} satisfies Record<SessionNotificationsKey, string>

/** Brazilian Portuguese dictionary, checked complete against the zh key set. */
export const pt = {
  'settings.title': 'Notificações de sessão',
  'settings.description': 'Notificar este dispositivo quando um turno terminar ou uma sessão precisar da sua entrada. As notificações em segundo plano exigem que o Host esteja em execução.',
  'settings.blocked': 'As notificações estão bloqueadas para este site nas configurações do navegador. Permita-as lá e tente novamente.',
  'settings.failed': 'Não foi possível ativar as notificações. Tente novamente.',
  'settings.push.active': 'As notificações em segundo plano estão ativas neste dispositivo.',
  'settings.push.error': 'As notificações em segundo plano estão temporariamente indisponíveis. As notificações continuam enquanto esta página estiver aberta, e este dispositivo tentará novamente automaticamente.',
  'settings.push.install': 'No iPhone e iPad (iOS 16.4 ou posterior), adicione o DeepSeek Harness à Tela de Início para receber notificações com o aplicativo fechado.',
  ...NOTIFICATION_EVENT_COPY.pt,
} satisfies Record<SessionNotificationsKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Browser notification settings and delivered notification text. */
    sessionNotifications: SessionNotificationsKey
  }
}
