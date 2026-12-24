/** Copy owned by the Session notifications plugin. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'settings.title': '桌面通知',
  'settings.description': '回合结束时，或会话需要你输入时，向此设备发送浏览器通知。',
  'settings.blocked': '此站点已在浏览器设置中阻止通知。请在浏览器设置中允许后重试。',
  'settings.failed': '无法启用通知，请重试。',
  'notification.turnCompleted': '回合已结束',
  'notification.turnFailed': '回合失败',
  'notification.approval': '等待你的批准',
  'notification.planReview': '计划等待你的审阅',
  'notification.question': '有问题等待你的回答',
  'notification.input': '需要你的输入',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<string, string>

/** The notification namespace key union. */
export type SessionNotificationsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'settings.title': 'Desktop notifications',
  'settings.description': 'Notify this device when a turn finishes or a Session needs your input.',
  'settings.blocked': 'Notifications are blocked for this site in your browser settings. Allow them there, then try again.',
  'settings.failed': 'Could not enable notifications. Try again.',
  'notification.turnCompleted': 'Turn finished',
  'notification.turnFailed': 'Turn failed',
  'notification.approval': 'Waiting for your approval',
  'notification.planReview': 'Plan waiting for your review',
  'notification.question': 'Question waiting for your answer',
  'notification.input': 'Input needed',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

/** Japanese dictionary, checked complete against the zh key set. */
export const ja = {
  'settings.title': 'デスクトップ通知',
  'settings.description': 'ターンの終了時、またはセッションが入力を必要とするときに、このデバイスへブラウザ通知を送ります。',
  'settings.blocked': 'このサイトの通知はブラウザの設定でブロックされています。ブラウザの設定で許可してから、もう一度お試しください。',
  'settings.failed': '通知を有効にできませんでした。もう一度お試しください。',
  'notification.turnCompleted': 'ターンが終了しました',
  'notification.turnFailed': 'ターンが失敗しました',
  'notification.approval': '承認を待っています',
  'notification.planReview': '計画のレビューを待っています',
  'notification.question': '質問への回答を待っています',
  'notification.input': '入力が必要です',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

/** Spanish dictionary, checked complete against the zh key set. */
export const es = {
  'settings.title': 'Notificaciones de escritorio',
  'settings.description': 'Avisa a este dispositivo cuando termine un turno o una sesión necesite tu entrada.',
  'settings.blocked': 'Las notificaciones están bloqueadas para este sitio en la configuración del navegador. Permítelas allí y vuelve a intentarlo.',
  'settings.failed': 'No se pudieron activar las notificaciones. Inténtalo de nuevo.',
  'notification.turnCompleted': 'Turno finalizado',
  'notification.turnFailed': 'El turno falló',
  'notification.approval': 'Esperando tu aprobación',
  'notification.planReview': 'Plan esperando tu revisión',
  'notification.question': 'Pregunta esperando tu respuesta',
  'notification.input': 'Se necesita tu entrada',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

/** French dictionary, checked complete against the zh key set. */
export const fr = {
  'settings.title': 'Notifications de bureau',
  'settings.description': 'Signaler sur cet appareil lorsqu’un tour se termine ou qu’une session attend votre saisie.',
  'settings.blocked': 'Les notifications sont bloquées pour ce site dans les paramètres du navigateur. Autorisez-les, puis réessayez.',
  'settings.failed': 'Impossible d’activer les notifications. Réessayez.',
  'notification.turnCompleted': 'Tour terminé',
  'notification.turnFailed': 'Le tour a échoué',
  'notification.approval': 'En attente de votre approbation',
  'notification.planReview': 'Plan en attente de votre relecture',
  'notification.question': 'Question en attente de votre réponse',
  'notification.input': 'Votre saisie est requise',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

/** German dictionary, checked complete against the zh key set. */
export const de = {
  'settings.title': 'Desktop-Benachrichtigungen',
  'settings.description': 'Benachrichtige dieses Gerät, wenn ein Durchlauf endet oder eine Sitzung deine Eingabe braucht.',
  'settings.blocked': 'Benachrichtigungen sind für diese Website in den Browsereinstellungen blockiert. Erlaube sie dort und versuche es erneut.',
  'settings.failed': 'Benachrichtigungen konnten nicht aktiviert werden. Versuche es erneut.',
  'notification.turnCompleted': 'Durchlauf beendet',
  'notification.turnFailed': 'Durchlauf fehlgeschlagen',
  'notification.approval': 'Wartet auf deine Freigabe',
  'notification.planReview': 'Plan wartet auf deine Prüfung',
  'notification.question': 'Frage wartet auf deine Antwort',
  'notification.input': 'Eingabe erforderlich',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

/** Russian dictionary, checked complete against the zh key set. */
export const ru = {
  'settings.title': 'Уведомления на рабочем столе',
  'settings.description': 'Уведомлять это устройство, когда раунд завершается или сеансу нужен ваш ввод.',
  'settings.blocked': 'Уведомления для этого сайта заблокированы в настройках браузера. Разрешите их там и повторите попытку.',
  'settings.failed': 'Не удалось включить уведомления. Попробуйте ещё раз.',
  'notification.turnCompleted': 'Раунд завершён',
  'notification.turnFailed': 'Раунд завершился с ошибкой',
  'notification.approval': 'Ожидает вашего одобрения',
  'notification.planReview': 'План ожидает вашей проверки',
  'notification.question': 'Вопрос ожидает вашего ответа',
  'notification.input': 'Нужен ваш ввод',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

/** Brazilian Portuguese dictionary, checked complete against the zh key set. */
export const pt = {
  'settings.title': 'Notificações da área de trabalho',
  'settings.description': 'Notificar este dispositivo quando um turno terminar ou uma sessão precisar da sua entrada.',
  'settings.blocked': 'As notificações estão bloqueadas para este site nas configurações do navegador. Permita-as lá e tente novamente.',
  'settings.failed': 'Não foi possível ativar as notificações. Tente novamente.',
  'notification.turnCompleted': 'Turno concluído',
  'notification.turnFailed': 'O turno falhou',
  'notification.approval': 'Aguardando sua aprovação',
  'notification.planReview': 'Plano aguardando sua revisão',
  'notification.question': 'Pergunta aguardando sua resposta',
  'notification.input': 'Entrada necessária',
  'notification.fallbackTitle': 'DeepSeek Harness',
} satisfies Record<SessionNotificationsKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Browser notification settings and delivered notification text. */
    sessionNotifications: SessionNotificationsKey
  }
}
