/**
 * What went wrong, in words an author can act on. The technical message is kept for the
 * tooltip and for bug reports; the plain one says what happened and what to do next.
 */
const PLAIN: [RegExp, string][] = [
  [/credit_balance_exhausted|no credits remaining/i, 'OpenAI сообщает, что кредиты закончились. Проверьте Billing → Credit grants организации API. При наличии права на кредиты ChatGPT их можно получить в Settings → Billing. После пополнения продолжайте с тем же ключом.'],
  [/insufficient_quota|exceeded your current quota|billing_hard_limit_reached/i, 'Недостаточно квоты API OpenAI. Перед продолжением проверьте баланс и лимит расходов проекта на platform.openai.com.'],
  [/\b429\b|rate.?limit|too many requests/i, 'Сервис ИИ временно отклоняет запросы: слишком много запросов или исчерпан баланс. Повторите позже.'],
  [/no json found|response incomplete|unexpected token|unexpected end of json|invalid json|did not match|zod|invalid_type/i, 'Ответ ИИ получен в некорректном формате. Повтор запроса обычно помогает.'],
  [/fetch failed|econn|enotfound|etimedout|network|socket hang up|stalled|timed? ?out/i, 'Quillgon не смог подключиться к сервису ИИ. Проверьте интернет и повторите попытку.'],
  [/\b(500|502|503|504|529)\b|overloaded|server error/i, 'В сервисе ИИ произошла ошибка. Повторите немного позже.'],
  [/wait for the running job/i, 'Выполняется другая задача. Повторите после её завершения.'],
  [/card and prose both changed/i, 'План и текст сцены изменились после последнего согласования. Откройте сцену и выберите правильную версию.'],
  [/accept or reject the \d+ proposed plot point/i, 'Некоторые сюжетные повороты ещё ожидают решения. Примите или отклоните каждый.'],
  [/still needs decisions/i, 'Некоторые сцены ожидают решения. Сначала примите или отклоните каждую.'],
  [/could not be saved, so nothing was run/i, 'Последние правки не удалось сохранить, поэтому задача не началась. Проверьте свободное место на диске и повторите попытку.'],
  [/pandoc/i, 'Для этого формата требуется бесплатный Pandoc, который не установлен. Экспорт Markdown работает без него.'],
];

/** The plain version of an error message; messages already written for the author pass through. */
export function plainError(message: string): string {
  for (const [re, plain] of PLAIN) if (re.test(message)) return plain;
  return message;
}

/** The technical text, when it differs from the plain one: for a tooltip or a bug report. */
export const technicalDetail = (message: string) => (plainError(message) === message ? undefined : message);
