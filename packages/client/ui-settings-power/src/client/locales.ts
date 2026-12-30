/** Copy of the sleep hold settings row. */

/** Locale namespace of the row. */
export const NS = 'settings.power'

/** English copy, the key source for every other language. */
export const en = {
  title: 'Keep the computer awake',
  hint: 'While a session is running, dsh stops the computer where it runs from going to sleep. The screen can still turn off.',
  switchLabel: 'Keep the computer awake while sessions run',
  active: 'Sleep is being prevented now',
  unsupported: 'This system has no supported way to prevent sleep.',
  failed: "Couldn't prevent sleep. Sessions keep running, but the computer may go to sleep.",
  saveFailed: "Couldn't save the setting. Try again.",
}

/** Message key of the row. */
export type PowerRowKey = keyof typeof en

/** Chinese copy, checked against the English keys. */
export const zh = {
  title: '保持电脑唤醒',
  hint: '有会话正在运行时，dsh 会阻止它所在的电脑进入睡眠。屏幕仍可关闭。',
  switchLabel: '有会话运行时保持电脑唤醒',
  active: '正在阻止睡眠',
  unsupported: '此系统没有受支持的阻止睡眠方式。',
  failed: '无法阻止睡眠。会话会继续运行，但电脑可能进入睡眠。',
  saveFailed: '无法保存设置，请重试。',
} satisfies Record<PowerRowKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  title: 'コンピューターをスリープさせない',
  hint: 'セッションの実行中は、dsh が動作しているコンピューターをスリープさせません。画面は消えることがあります。',
  switchLabel: 'セッションの実行中はコンピューターをスリープさせない',
  active: '現在スリープを防いでいます',
  unsupported: 'このシステムにはスリープを防ぐ方法がありません。',
  failed: 'スリープを防げませんでした。セッションは続行しますが、コンピューターがスリープする可能性があります。',
  saveFailed: '設定を保存できませんでした。もう一度お試しください。',
} satisfies Record<PowerRowKey, string>

/** Spanish copy, checked against the English keys. */
export const es = {
  title: 'Mantener el equipo despierto',
  hint: 'Mientras hay una sesión corriendo, dsh impide que se suspenda el equipo donde corre. La pantalla puede apagarse igualmente.',
  switchLabel: 'Mantener el equipo despierto mientras hay sesiones corriendo',
  active: 'Ahora se está impidiendo la suspensión',
  unsupported: 'Este sistema no tiene una forma admitida de impedir la suspensión.',
  failed: 'No se pudo impedir la suspensión. Las sesiones siguen, pero el equipo puede suspenderse.',
  saveFailed: 'No se pudo guardar el ajuste. Inténtalo de nuevo.',
} satisfies Record<PowerRowKey, string>

/** French copy, checked against the English keys. */
export const fr = {
  title: "Empêcher la mise en veille de l'ordinateur",
  hint: "Pendant qu'une session s'exécute, dsh empêche l'ordinateur sur lequel il tourne de se mettre en veille. L'écran peut quand même s'éteindre.",
  switchLabel: "Empêcher la mise en veille pendant l'exécution des sessions",
  active: 'La mise en veille est empêchée',
  unsupported: "Ce système ne permet pas d'empêcher la mise en veille.",
  failed: "Impossible d'empêcher la mise en veille. Les sessions continuent, mais l'ordinateur peut se mettre en veille.",
  saveFailed: "Impossible d'enregistrer le réglage. Réessayez.",
} satisfies Record<PowerRowKey, string>

/** German copy, checked against the English keys. */
export const de = {
  title: 'Computer wach halten',
  hint: 'Solange eine Sitzung läuft, verhindert dsh, dass der Computer, auf dem es läuft, in den Ruhezustand wechselt. Der Bildschirm kann sich trotzdem ausschalten.',
  switchLabel: 'Computer wach halten, solange Sitzungen laufen',
  active: 'Ruhezustand wird gerade verhindert',
  unsupported: 'Dieses System bietet keine unterstützte Möglichkeit, den Ruhezustand zu verhindern.',
  failed: 'Ruhezustand konnte nicht verhindert werden. Sitzungen laufen weiter, aber der Computer kann in den Ruhezustand wechseln.',
  saveFailed: 'Einstellung konnte nicht gespeichert werden. Versuchen Sie es erneut.',
} satisfies Record<PowerRowKey, string>

/** Russian copy, checked against the English keys. */
export const ru = {
  title: 'Не давать компьютеру засыпать',
  hint: 'Пока выполняется сессия, dsh не даёт компьютеру, на котором он работает, перейти в спящий режим. Экран при этом может выключаться.',
  switchLabel: 'Не давать компьютеру засыпать во время сессий',
  active: 'Сейчас спящий режим запрещён',
  unsupported: 'В этой системе нет поддерживаемого способа запретить спящий режим.',
  failed: 'Не удалось запретить спящий режим. Сессии продолжаются, но компьютер может уснуть.',
  saveFailed: 'Не удалось сохранить настройку. Попробуйте ещё раз.',
} satisfies Record<PowerRowKey, string>

/** Portuguese copy, checked against the English keys. */
export const pt = {
  title: 'Manter o computador ativo',
  hint: 'Enquanto uma sessão estiver em execução, o dsh impede que o computador onde ele roda entre em suspensão. A tela ainda pode desligar.',
  switchLabel: 'Manter o computador ativo enquanto houver sessões em execução',
  active: 'A suspensão está sendo impedida agora',
  unsupported: 'Este sistema não tem uma forma compatível de impedir a suspensão.',
  failed: 'Não foi possível impedir a suspensão. As sessões continuam, mas o computador pode entrar em suspensão.',
  saveFailed: 'Não foi possível salvar a configuração. Tente novamente.',
} satisfies Record<PowerRowKey, string>
