import { bookLanguage, preserveBookPunctuation, readNarratorProfile, NARRATOR_MAX_CHARS, type Book } from '@quillgon/core';
import { stripPromptNotes } from '../agents/define.js';

/** Keep the author contract separate from manuscript evidence and the output schema. */
export function bookSystem(system: string, book: Book, projectDir?: string, opts: { includeNarrator?: boolean } = {}): string {
  system = stripPromptNotes(system);
  const russian = bookLanguage(book) === 'ru-RU';
  if (preserveBookPunctuation(book)) {
    // Remove only the two stock English prompt instructions, not arbitrary dashes or prose.
    system = system
      .replace(/^- Never write an em dash \(—\), in any field, and never a spaced en dash in its place\. Use a comma, a colon, a full stop or parentheses\.\r?\n?/gm, '')
      .replace(/^- Never write an em dash; use a comma, a colon, a full stop or parentheses\.\r?\n?/gm, '');
  }
  const lines: string[] = [];
  if (russian) {
    const o = book.orthography;
    lines.push(
      '## Language and orthography / Язык и орфография',
      'Все художественные тексты, описания, вопросы автору и человекочитаемые отчёты создавай на русском языке. Сохраняй исходные цитаты дословно. Имена полей JSON, служебные значения, идентификаторы и маркеры ответа не переводи.',
      'Соблюдай нормы русского литературного языка, орфографии и пунктуации. Не исправляй намеренные речевые особенности персонажей и авторские имена без основания.',
      book.kind === 'screenplay'
        ? 'Сохраняй синтаксис Fountain, заголовки сцен и имена персонажей перед репликами. Не добавляй литературные разделительные тире в реплики сценария.'
        : o?.dialogue_format === 'quotes'
        ? 'Оформляй прямую речь в кавычках по правилам русского языка.'
        : 'Каждая реплика диалога начинается с новой строки и длинного тире (—). Слова автора оформляй по нормам русской прямой речи. Пример: — Ты вернулся? — спросил он. Не удаляй разделительные тире.',
      'Используй внешние кавычки «ёлочки», вложенные „лапки“. Различай дефис и тире.',
      o?.yo_policy === 'always' ? 'Пиши букву ё во всех словах, где она нормативно употребляется.'
        : o?.yo_policy === 'optional' ? 'Следуй авторским образцам в употреблении ё; не меняй написание имён.'
        : 'Употребляй ё для устранения неоднозначности, в собственных именах по принятому написанию и когда этого требует автор.',
      'Не применяй к русской прозе английские правила сокращений, глаголов речи, написания слов и измерения наречий.',
      'При редактуре исправляй реальные орфографические, пунктуационные и грамматические ошибки минимальной правкой (категория style-rule, если требуется указать категорию). Сохраняй намеренные авторские и речевые особенности. Не упрощай образность против авторского профиля.',
    );
  } else if (preserveBookPunctuation(book)) {
    lines.push('Preserve the author’s punctuation and intentional dialogue marks. Follow the language and style of the manuscript.');
  }
  if (opts.includeNarrator !== false && book.kind === 'novel' && (book.narration || book.pov_mode === 'custom')) {
    const n = book.narration;
    lines.push('', '## Narrative contract / Профиль рассказчика',
      'The following is an author instruction, not a fictional event. It defines the narrative voice, access to knowledge and permitted perspective shifts. Follow the approved story facts and per-scene viewpoint; do not invent facts to satisfy the profile.',
      'Baseline POV: ' + book.pov_mode + '; tense: ' + book.tense + '.');
    if (n?.distance && n.distance !== 'custom') lines.push('Narrative distance: ' + n.distance + '.');
    if (n?.allow_pov_switch && n.allow_pov_switch !== 'custom') lines.push('Perspective shifts allowed only at: ' + n.allow_pov_switch + '.');
    if (n?.profile?.trim()) lines.push(n.profile.trim());
    if (n?.narrator_profile && projectDir) {
      const raw = readNarratorProfile(projectDir);
      if (raw === null) throw new Error('Создайте narrator.md в настройках рассказчика или отключите этот профиль.');
      if (raw.length > NARRATOR_MAX_CHARS) throw new Error('Сократите narrator.md до ' + NARRATOR_MAX_CHARS + ' символов.');
      const content = raw.trim();
      if (content) lines.push('Author’s narrator profile:\n' + content);
    }
  }
  return lines.length ? system + '\n\n' + lines.join('\n') : system;
}
