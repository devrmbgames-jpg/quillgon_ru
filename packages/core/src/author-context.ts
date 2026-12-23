import type { Project } from './project.js';
import { activeFacts, stateBefore } from './project.js';
import type { CharacterBio, SceneCard } from './schemas/index.js';
import { relevantFacts } from './scope.js';

export function usesCharacterProfiles(p: Project): boolean {
  return p.book.kind === 'novel' && !!p.book.writing.use_character_profiles;
}

function profile(bio: CharacterBio): string {
  const fields: [string, string][] = [
    ['Роль', bio.role], ['Имена и псевдонимы', bio.aliases.join(', ')], ['Цели', bio.goals.join('; ')],
    ['Желание', bio.want], ['Потребность', bio.need], ['Прошлый опыт', bio.wound], ['Заблуждение', bio.lie], ['Развитие', bio.arc],
  ];
  return [`### ${bio.name} (${bio.id})`, ...fields.filter(([, value]) => value.trim()).map(([label, value]) => `- ${label}: ${value}`), bio.background.trim()].filter(Boolean).join('\n');
}

/** Whole-cast context is for planning, not drafting or simulated readers. */
export function authorPlanningContext(p: Project, includeFacts = true, preserveCast = false): string {
  if (!usesCharacterProfiles(p)) return '';
  const cast = [...p.characters.values()];
  const query = [p.intent.premise, p.intent.notes, ...[...p.plotPoints.values()].map((point) => point.description)].join('\n');
  const facts = includeFacts ? relevantFacts(p, {
    query,
    must: p.factGlossary.facts.filter((f) => f.characters?.length || f.locations?.length || f.private_until_revealed).map((f) => f.id),
  }) : [];
  return [
    '## Утверждённый авторский канон',
    'Биографии определяют характеры и мотивацию. Сохраняй их id и утверждённые сведения. При конфликте приоритет у автора. Привязка факта не означает знание персонажем. Раскрытия соответствуют авторскому плану; существенные открытые решения — в needs_decision.',
    preserveCast && 'В результате структуры нужны карточки только новых персонажей; существующие биографии и голоса приложение сохранит. Используй прежние id.',
    ...cast.map((c) => profile(c.bio)),
    facts.length && ['## Канон, включая закрытые авторские факты', ...facts.map((f) => `- ${f.id}${f.private_until_revealed ? ' [закрыто до раскрытия]' : ''}: ${f.statement}`)].join('\n'),
    p.locations.locations.length && ['## Описания мест', ...p.locations.locations.map((loc) => `- ${loc.id}: ${loc.name}${loc.description ? '. ' + loc.description : ''}`)].join('\n'),
  ].filter(Boolean).join('\n\n');
}

/** Only the scene's cast, location and explicitly relevant facts. Never send the whole cast
 * or an unrelated secret to a prose agent. Links identify relevance, not knowledge. */
export function authorSceneContext(p: Project, card: SceneCard, opts: { voices?: boolean; facts?: boolean; omitReveals?: boolean } = {}): string {
  if (!usesCharacterProfiles(p)) return '';
  const ids = new Set([card.pov, ...card.characters]);
  const cast = [...ids].flatMap((id) => {
    const ch = p.characters.get(id);
    return ch ? [ch] : [];
  });
  const knowledge = [...ids].map((id) => ({
    id,
    name: p.characters.get(id)?.bio.name ?? id,
    knows: stateBefore(p, id, card.id)?.snapshot.knows ?? [],
  }));
  const known = new Set(knowledge.flatMap((entry) => entry.knows));
  const reveals = new Set(card.reveals);
  const mentioned = new Set(card.mentions.map((m) => m.fact));
  const facts = opts.facts === false ? [] : activeFacts(p, card.id, false).filter((f) => {
    if (opts.omitReveals && reveals.has(f.id)) return false;
    if (f.private_until_revealed) return reveals.has(f.id) || known.has(f.id);
    return reveals.has(f.id) || known.has(f.id) || mentioned.has(f.id) ||
      f.characters?.some((id) => ids.has(id)) || f.locations?.includes(card.location);
  });
  const location = p.locations.locations.find((l) => l.id === card.location);
  return [
    '## Авторские карточки участников сцены',
    'Используй нужные сведения для действий, восприятия и речи. Характер, биография и канон служат контекстом, а раскрытия и знания зависят от событий сцены. Речевые привычки проявляются по обстоятельствам; образцы реплик помогают услышать голос. Выбирай подходящую деталь, сохраняя свободу героя говорить серьёзно, просто или неожиданно для собеседника.',
    ...cast.map((c) => [
      profile(c.bio),
      opts.voices !== false && ['Речь:',
        ...c.voice.speech_patterns.map((v) => '- ' + v),
        c.voice.sample_lines.length && 'Примеры интонации: ' + c.voice.sample_lines.join(' / '),
        ...c.voice.avoid.map((v) => '- Нехарактерно: ' + v),
        c.voice.notes.trim(),
      ].filter(Boolean).join('\n'),
    ].filter(Boolean).join('\n')),
    location?.description && `## Место\n${location.name}: ${location.description}`,
    facts.length && ['## Факты, относящиеся к сцене', ...facts.map((f) => `- ${f.id}${f.private_until_revealed ? ' [согласно знаниям и раскрытиям сцены]' : ''}: ${f.statement}`)].join('\n'),
    knowledge.length && [
      '## Установленные знания каждого участника к началу сцены',
      ...knowledge.map((entry) => `- ${entry.name} (${entry.id}): ${entry.knows.join(', ') || '(нет записанных знаний)'}`),
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
}
