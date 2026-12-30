/** Browser Session reminder copy: the General settings row and the notification body for each transition. */

/** English browser reminder copy; the bodies match the Desktop shell's native reminders. */
export const en = {
  'row.title': 'Browser notifications',
  'row.hint': 'Show a notification with the session title when a session finishes, fails, or needs your answer while this tab is in the background.',
  'row.switch': 'Show browser notifications',
  'row.denied': "The browser is blocking notifications for this site. Allow them in the browser's site settings, then turn this on again.",
  'row.unsupported': "This browser doesn't support notifications.",
  'row.insecure': 'Notifications need this page to be opened on localhost or over HTTPS.',
  'body.completed': 'Session completed.',
  'body.failed': 'Session failed.',
  'body.needsInput': 'Session needs your input.',
}

/** Keys shared by every dictionary. */
export type SessionAttentionKey = keyof typeof en

/** Chinese browser reminder copy. */
export const zh: Record<SessionAttentionKey, string> = {
  'row.title': '浏览器通知',
  'row.hint': '此标签页在后台时，会话完成、失败或需要你回复时，显示包含会话标题的通知',
  'row.switch': '显示浏览器通知',
  'row.denied': '浏览器已阻止此网站的通知。请在浏览器的网站设置中允许通知，然后重新开启',
  'row.unsupported': '此浏览器不支持通知',
  'row.insecure': '需要通过 localhost 或 HTTPS 打开此页面才能使用通知',
  'body.completed': '会话已完成。',
  'body.failed': '会话失败。',
  'body.needsInput': '会话需要你处理。',
}

/** Japanese browser reminder copy. */
export const ja: Record<SessionAttentionKey, string> = {
  'row.title': 'ブラウザー通知',
  'row.hint': 'このタブがバックグラウンドにあるとき、セッションの完了、失敗、または回答待ちをセッション名付きの通知で知らせます。',
  'row.switch': 'ブラウザー通知を表示',
  'row.denied': 'ブラウザーがこのサイトの通知をブロックしています。ブラウザーのサイト設定で通知を許可してから、もう一度オンにしてください。',
  'row.unsupported': 'このブラウザーは通知に対応していません。',
  'row.insecure': '通知を使うには、このページを localhost または HTTPS で開いてください。',
  'body.completed': 'セッションが完了しました。',
  'body.failed': 'セッションが失敗しました。',
  'body.needsInput': 'セッションに入力が必要です。',
}

/** Spanish browser reminder copy. */
export const es: Record<SessionAttentionKey, string> = {
  'row.title': 'Avisos del navegador',
  'row.hint': 'Muestra un aviso con el título de la sesión cuando una sesión termina, falla o necesita tu respuesta mientras esta pestaña está en segundo plano.',
  'row.switch': 'Mostrar avisos del navegador',
  'row.denied': 'El navegador bloquea los avisos de este sitio. Permítelos en los ajustes del sitio del navegador y vuelve a activar esta opción.',
  'row.unsupported': 'Este navegador no admite avisos.',
  'row.insecure': 'Los avisos necesitan que esta página se abra en localhost o por HTTPS.',
  'body.completed': 'La sesión terminó.',
  'body.failed': 'La sesión falló.',
  'body.needsInput': 'La sesión necesita tu intervención.',
}

/** French browser reminder copy. */
export const fr: Record<SessionAttentionKey, string> = {
  'row.title': 'Notifications du navigateur',
  'row.hint': "Affiche une notification avec le titre de la session lorsqu'une session se termine, échoue ou attend votre réponse pendant que cet onglet est en arrière-plan.",
  'row.switch': 'Afficher les notifications du navigateur',
  'row.denied': 'Le navigateur bloque les notifications de ce site. Autorisez-les dans les paramètres du site du navigateur, puis réactivez cette option.',
  'row.unsupported': 'Ce navigateur ne prend pas en charge les notifications.',
  'row.insecure': 'Les notifications nécessitent que cette page soit ouverte sur localhost ou en HTTPS.',
  'body.completed': 'La session est terminée.',
  'body.failed': 'La session a échoué.',
  'body.needsInput': 'La session attend votre intervention.',
}

/** German browser reminder copy. */
export const de: Record<SessionAttentionKey, string> = {
  'row.title': 'Browser-Benachrichtigungen',
  'row.hint': 'Zeigt eine Benachrichtigung mit dem Sitzungstitel an, wenn eine Sitzung abgeschlossen ist, fehlschlägt oder Ihre Antwort benötigt, während dieser Tab im Hintergrund ist.',
  'row.switch': 'Browser-Benachrichtigungen anzeigen',
  'row.denied': 'Der Browser blockiert Benachrichtigungen für diese Website. Erlauben Sie sie in den Website-Einstellungen des Browsers und schalten Sie diese Option dann erneut ein.',
  'row.unsupported': 'Dieser Browser unterstützt keine Benachrichtigungen.',
  'row.insecure': 'Benachrichtigungen erfordern, dass diese Seite über localhost oder HTTPS geöffnet wird.',
  'body.completed': 'Sitzung abgeschlossen.',
  'body.failed': 'Sitzung fehlgeschlagen.',
  'body.needsInput': 'Sitzung benötigt Ihre Eingabe.',
}

/** Russian browser reminder copy. */
export const ru: Record<SessionAttentionKey, string> = {
  'row.title': 'Уведомления браузера',
  'row.hint': 'Показывает уведомление с названием сессии, когда сессия завершается, завершается с ошибкой или ждёт вашего ответа, пока эта вкладка в фоне.',
  'row.switch': 'Показывать уведомления браузера',
  'row.denied': 'Браузер блокирует уведомления для этого сайта. Разрешите их в настройках сайта в браузере, затем снова включите этот параметр.',
  'row.unsupported': 'Этот браузер не поддерживает уведомления.',
  'row.insecure': 'Для уведомлений эту страницу нужно открыть через localhost или по HTTPS.',
  'body.completed': 'Сессия завершена.',
  'body.failed': 'Сессия завершилась с ошибкой.',
  'body.needsInput': 'Сессия ожидает вашего ответа.',
}

/** Portuguese browser reminder copy. */
export const pt: Record<SessionAttentionKey, string> = {
  'row.title': 'Notificações do navegador',
  'row.hint': 'Mostra uma notificação com o título da sessão quando uma sessão termina, falha ou precisa da sua resposta enquanto esta aba está em segundo plano.',
  'row.switch': 'Mostrar notificações do navegador',
  'row.denied': 'O navegador está bloqueando as notificações deste site. Permita-as nas configurações do site no navegador e ative esta opção novamente.',
  'row.unsupported': 'Este navegador não oferece suporte a notificações.',
  'row.insecure': 'As notificações exigem que esta página seja aberta em localhost ou via HTTPS.',
  'body.completed': 'A sessão terminou.',
  'body.failed': 'A sessão falhou.',
  'body.needsInput': 'A sessão precisa da sua atenção.',
}
