/** Localized notification event copy shared by Host Web Push payloads and page notifications. */

/** Built-in locales with notification event copy, in dictionary order. */
export const NOTIFICATION_LOCALES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const

/** Notification event copy owned by this package. */
export const NOTIFICATION_EVENT_COPY = {
  zh: {
    'notification.turnCompleted': '回合已结束',
    'notification.turnFailed': '回合失败',
    'notification.approval': '等待你的批准',
    'notification.planReview': '计划等待你的审阅',
    'notification.question': '有问题等待你的回答',
    'notification.input': '需要你的输入',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  en: {
    'notification.turnCompleted': 'Turn finished',
    'notification.turnFailed': 'Turn failed',
    'notification.approval': 'Waiting for your approval',
    'notification.planReview': 'Plan waiting for your review',
    'notification.question': 'Question waiting for your answer',
    'notification.input': 'Input needed',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  ja: {
    'notification.turnCompleted': 'ターンが終了しました',
    'notification.turnFailed': 'ターンが失敗しました',
    'notification.approval': '承認を待っています',
    'notification.planReview': '計画のレビューを待っています',
    'notification.question': '質問への回答を待っています',
    'notification.input': '入力が必要です',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  es: {
    'notification.turnCompleted': 'Turno finalizado',
    'notification.turnFailed': 'El turno falló',
    'notification.approval': 'Esperando tu aprobación',
    'notification.planReview': 'Plan esperando tu revisión',
    'notification.question': 'Pregunta esperando tu respuesta',
    'notification.input': 'Se necesita tu entrada',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  fr: {
    'notification.turnCompleted': 'Tour terminé',
    'notification.turnFailed': 'Le tour a échoué',
    'notification.approval': 'En attente de votre approbation',
    'notification.planReview': 'Plan en attente de votre relecture',
    'notification.question': 'Question en attente de votre réponse',
    'notification.input': 'Votre saisie est requise',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  de: {
    'notification.turnCompleted': 'Durchlauf beendet',
    'notification.turnFailed': 'Durchlauf fehlgeschlagen',
    'notification.approval': 'Wartet auf deine Freigabe',
    'notification.planReview': 'Plan wartet auf deine Prüfung',
    'notification.question': 'Frage wartet auf deine Antwort',
    'notification.input': 'Eingabe erforderlich',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  ru: {
    'notification.turnCompleted': 'Раунд завершён',
    'notification.turnFailed': 'Раунд завершился с ошибкой',
    'notification.approval': 'Ожидает вашего одобрения',
    'notification.planReview': 'План ожидает вашей проверки',
    'notification.question': 'Вопрос ожидает вашего ответа',
    'notification.input': 'Нужен ваш ввод',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
  pt: {
    'notification.turnCompleted': 'Turno concluído',
    'notification.turnFailed': 'O turno falhou',
    'notification.approval': 'Aguardando sua aprovação',
    'notification.planReview': 'Plano aguardando sua revisão',
    'notification.question': 'Pergunta aguardando sua resposta',
    'notification.input': 'Entrada necessária',
    'notification.fallbackTitle': 'DeepSeek Harness',
  },
} as const

/** One key of the localized notification event copy. */
export type NotificationEventCopyKey = keyof typeof NOTIFICATION_EVENT_COPY.en

/** Localized event copy used in push payloads and local notifications. */
export type NotificationEventCopy = Readonly<Record<NotificationEventCopyKey, string>>

const COPY_BY_LOCALE = new Map<string, NotificationEventCopy>(Object.entries(NOTIFICATION_EVENT_COPY))

/**
 * Resolve notification event copy for a stored browser locale, falling back to English.
 * @param locale - browser locale reported by a push subscription.
 * @returns localized event copy.
 */
export function notificationEventCopy(locale: string | undefined): NotificationEventCopy {
  const normalized = locale?.toLowerCase() ?? ''
  if (normalized !== '') {
    const exact = COPY_BY_LOCALE.get(normalized)
    if (exact !== undefined) return exact
    const base = normalized.split('-')[0] ?? ''
    const baseCopy = COPY_BY_LOCALE.get(base)
    if (baseCopy !== undefined) return baseCopy
  }
  return NOTIFICATION_EVENT_COPY.en
}
