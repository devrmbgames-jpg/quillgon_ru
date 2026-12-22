import type { Project } from './project.js';
import { stateBefore } from './project.js';
import type { CharacterBio, SceneCard } from './schemas/index.js';
import { relevantFacts } from './scope.js';

export function usesCharacterProfiles(p: Project): boolean {
  return p.book.kind === 'novel' && !!p.book.writing.use_character_profiles;
}

function profile(bio: CharacterBio): string {
  const fields: [string, string][] = [
    ['Role', bio.role], ['Aliases', bio.aliases.join(', ')], ['Goals', bio.goals.join('; ')],
    ['Want', bio.want], ['Need', bio.need], ['Wound', bio.wound], ['False belief', bio.lie], ['Arc', bio.arc],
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
    '## Existing author canon (binding, not a new story proposal)',
    'Existing biographies are the source of character identity and behaviour. Reuse their ids; do not replace their traits, histories or goals with new inventions. Resolve conflicts in favour of the author. A private fact or a fact linked to a character is not automatically known to that character. Do not schedule a private revelation before an author-approved turning point; put unresolved choices in needs_decision.',
    preserveCast && 'For the structure result, return character drafts only for new cast members; the application restores the existing cast and voice sheets. Reuse their ids everywhere.',
    ...cast.map((c) => profile(c.bio)),
    facts.length && ['## Canon facts (including author-only secrets)', ...facts.map((f) => `- ${f.id}${f.private_until_revealed ? ' [private until revealed]' : ''}: ${f.statement}`)].join('\n'),
    p.locations.locations.length && ['## Location descriptions', ...p.locations.locations.map((loc) => `- ${loc.id}: ${loc.name}${loc.description ? '. ' + loc.description : ''}`)].join('\n'),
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
  const facts = opts.facts === false ? [] : p.factGlossary.facts.filter((f) => {
    if (opts.omitReveals && reveals.has(f.id)) return false;
    if (f.private_until_revealed) return reveals.has(f.id) || known.has(f.id);
    return reveals.has(f.id) || known.has(f.id) || mentioned.has(f.id) ||
      f.characters?.some((id) => ids.has(id)) || f.locations?.includes(card.location);
  });
  const location = p.locations.locations.find((l) => l.id === card.location);
  return [
    '## Author profiles for this scene (binding, use only what is relevant)',
    'These are background instructions and evidence, not prose to repeat. Respect the scene and each character’s actual knowledge. A role, biography or canon fact is not itself permission to reveal a secret or explain all the lore.',
    ...cast.map((c) => [
      profile(c.bio),
      opts.voices !== false && ['Voice and speech:',
        ...c.voice.speech_patterns.map((v) => '- ' + v),
        c.voice.sample_lines.length && 'Examples (cadence only, do not copy): ' + c.voice.sample_lines.join(' / '),
        ...c.voice.avoid.map((v) => '- Avoid: ' + v),
        c.voice.notes.trim(),
      ].filter(Boolean).join('\n'),
    ].filter(Boolean).join('\n')),
    location?.description && `## Location\n${location.name}: ${location.description}`,
    facts.length && ['## Relevant canon facts (do not automatically reveal or attribute knowledge)', ...facts.map((f) => `- ${f.id}${f.private_until_revealed ? ' [restricted to planned knowledge/reveal]' : ''}: ${f.statement}`)].join('\n'),
    knowledge.length && [
      '## Established knowledge at scene start (per character, not shared automatically)',
      ...knowledge.map((entry) => `- ${entry.name} (${entry.id}): ${entry.knows.join(', ') || '(no tracked knowledge)'}`),
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
}
