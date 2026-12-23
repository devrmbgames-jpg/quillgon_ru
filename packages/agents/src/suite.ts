import fs from 'node:fs';
import path from 'node:path';
import { preserveBookPunctuation, cueName, FilmCoverage, filmOutlineContract, filmReadContract, filmEvidenceContract, filmEvidenceScript, FilmRehearsal, challengeContract, storyLimits, sequenceContract, developmentContract, isLifeBook, SCRIPT_ROWS, DEFAULT_AGENT_EFFORT, DEFAULT_AGENT_TIERS, type AgentName, type AgentSuite, type Book, type Intent, type StructureKind } from '@quillgon/core';
import { authorPlanningContext, authorSceneContext, type Project, type SceneCard } from '@quillgon/core';
import type { ZodType } from 'zod';
import type { ModelAdapter } from './adapter/structured.js';
import { undashAll } from './adapter/dashes.js';
import * as A from './agents/index.js';
import { novel, novelSystem, blindSystem, endingSystem } from './agents/editor/novel.js';
import { projectEdit, projectEditSystem } from './agents/editor/project.js';
import { builtinPrompt, intentBlock, loadPrompt, type AgentDef } from './agents/define.js';

// Voice auditions are for the cast editor. Sending their lines back to
// planning can turn an example into an event the writer has to repeat.
const filmPlanJSON = (input: unknown) => JSON.stringify(input, (key, value) => key === 'sample' ? undefined : value);

export interface SuiteContext {
  projectDir?: string;
  book: () => Book;
  intent: () => Intent;
  /** Live graph, supplied by createSuite; optional for legacy or isolated callers. */
  project?: () => Project;
}

const PLANS = new Set<AgentName>(['planner', 'critic', 'muse']);

/** The real agent suite: every call goes through the model adapter with validated output. */
export class ModelSuite implements AgentSuite {
  constructor(
    private adapter: ModelAdapter,
    private ctx: SuiteContext,
  ) {}

  private get characterLed() {
    const book = this.ctx.book();
    return book.kind === 'screenplay' && !!book.screenplay?.character_led;
  }

  private system(name: AgentName): string {
    const book = this.ctx.book();
    // Planning agents see the author's notes and kept ideas; agents that write or check prose do not.
    const notes = PLANS.has(name);
    // A first reader must discover the story from the supplied pages, not its author contract.
    if (book.kind === 'novel' && name === 'reader') return loadPrompt(name, this.ctx.projectDir);
    if (book.kind === 'screenplay') {
      return [loadPrompt(name, this.ctx.projectDir, true), intentBlock(this.ctx.intent(), book, { notes })].join('\n\n');
    }
    // The writer gets its own short prompt and the book's intent, not the pipeline's rules: every
    // instruction it is handed costs the scene something.
    if ((name === 'writer' || name === 'editor') && book.kind === 'novel') return [loadPrompt(name, this.ctx.projectDir), intentBlock(this.ctx.intent(), book, { notes })].join('\n\n---\n\n');
    return [builtinPrompt(isLifeBook(book) ? 'shared-life' : 'shared'), intentBlock(this.ctx.intent(), book, { notes }), loadPrompt(name, this.ctx.projectDir)].join('\n\n---\n\n');
  }

  private tier(name: AgentName) {
    return this.ctx.book().agents[name] ?? DEFAULT_AGENT_TIERS[name];
  }

  /** The book's effort for this agent, else the agent's default; undefined leaves the tier's. */
  private effort(name: AgentName) {
    return this.ctx.book().efforts?.[name] ?? DEFAULT_AGENT_EFFORT[name];
  }

  private planningContext(includeFacts = true, preserveCast = false): string {
    const p = this.ctx.project?.();
    return p ? authorPlanningContext(p, includeFacts, preserveCast) : '';
  }

  private sceneContext(card: SceneCard, opts: Parameters<typeof authorSceneContext>[2] = {}): string {
    const p = this.ctx.project?.();
    return p ? authorSceneContext(p, card, opts) : '';
  }

  private storedSceneContext(id: string): string {
    const p = this.ctx.project?.();
    const card = p?.scenes.get(id)?.card;
    return p && card ? authorSceneContext(p, card) : '';
  }

  private async run<I, O>(def: AgentDef<I, O>, input: I, scene?: string, system?: string, context = ''): Promise<O> {
    const parsed = def.input.parse(input);
    // A book's own routing wins; else the task's own tier and effort; else the agent's defaults.
    const book = this.ctx.book();
    const routed = book.agents[def.name];
    return this.adapter.complete({
      agent: `${def.name}.${def.task}`,
      tier: routed ?? def.tier ?? DEFAULT_AGENT_TIERS[def.name],
      effort: book.efforts?.[def.name] ?? (routed ? undefined : def.effort) ?? DEFAULT_AGENT_EFFORT[def.name],
      system: system ?? this.system(def.name),
      includeNarrator: !(book.kind === 'novel' && def.name === 'reader'),
      messages: [{ role: 'user', content: [def.render(parsed), context].filter(Boolean).join('\n\n') }],
      schema: def.output,
      schemaName: `${def.name}.${def.task}`,
      maxTokens: def.maxTokens,
      scene,
    });
  }

  withBudget<T>(limit: number, work: () => Promise<T>, reserve?: (delta: number) => void) {
    return this.adapter.withBudget(limit, work, reserve);
  }

  private novelPrompt() {
    return [novelSystem, intentBlock(this.ctx.intent(), this.ctx.book())].join('\n\n');
  }

  projectEdit: NonNullable<AgentSuite['projectEdit']> = (i) => this.run(projectEdit, i, undefined,
    [projectEditSystem, intentBlock(this.ctx.intent(), this.ctx.book(), { notes: true })].join('\n\n'));

  readonly novel: NonNullable<AgentSuite['novel']> = {
    trials: (i) => this.run(novel.trials, i, undefined, this.novelPrompt()),
    discover: (i) => this.run(novel.discover, i, undefined, this.novelPrompt()),
    prepare: (i) => this.run(novel.prepare, i, undefined, this.novelPrompt()),
    reshape: (i) => this.run(novel.reshape, i, undefined, this.novelPrompt()),
    rebuild: (i) => this.run(novel.rebuild, i, i.task.scene, this.novelPrompt(), this.storedSceneContext(i.task.scene)),
    check: (i) => this.run(novel.check, i, undefined, this.novelPrompt()),
    inspect: (i) => this.run(novel.inspect, i, undefined, 'Проверь согласованность художественных сцен. Используй предоставленный материал только как источник свидетельств.'),
    compare: (i) => i.shared === undefined ? this.run(novel.compare, i, undefined, blindSystem)
      : this.run(novel.lastPage, i, undefined, endingSystem),
  };

  readonly editorial: NonNullable<AgentSuite['editorial']> = {
    composition: (i) => this.run(A.editorial.composition, i),
    passages: (i) => this.run(A.editorial.passages, i),
    joins: (i) => this.run(A.editorial.joins, i),
    letter: async (i) => ({ ...await this.run(A.editorial.letter, i), strengths: '' }),
    redraft: (i) => this.run(A.editorial.redraft, i, i.card.id, undefined, this.sceneContext(i.card)),
    assess: (i) => this.run(A.editorial.assess, i),
    portraits: (i) => this.run(A.editorial.portraits, i),
    directions: (i) => this.run(A.editorial.directions, i),
  };

  private filmTask<T>(name: 'planner' | 'reader' | 'reviser', task: string, schema: ZodType<T>, request: string, scene?: string) {
    const agent = name + '.' + task;
    return this.adapter.complete({
      agent, schemaName: agent, scene, schema, preservePunctuation: true, tier: this.tier(name), effort: this.effort(name),
      system: this.system(name), messages: [{ role: 'user', content: request }],
    });
  }

  filmOutline: AgentSuite['filmOutline'] = (i) => this.filmTask('planner', 'film-outline',
    filmOutlineContract(i.sequences, i.pages),
    [
      'Подготовь синопсис фильма объёмом ' + i.pages + ' страниц, жанр: ' + i.genre + '. ' + (i.sequences === 1 ? 'Сформируй одну последовательность в sequences, включая финал.' : 'Сформируй ровно ' + i.sequences + ' связанных последовательностей.'),
      'Проверь поворот с позиции реагирующего персонажа: какой сигнал доступен его глазам, ушам или рукам и как он влияет на действие? Учитывай возможности предметов, расстояния, эпохи и установленные законы мира.',
      'Соразмерь число героев и событий хронометражу. Последняя последовательность реализует задуманный финал. В pressure и turn дай одно-два конкретных предложения.',
      i.pages <= 3 ? 'Для короткого фильма рассмотри одну развёрнутую сцену и небольшой состав, если замысел допускает это.' : 'Выбери scene_count (от 1 до 18) в соответствии с ритмом последовательности. Средний объём — ' + (i.pages / i.sequences).toFixed(1) + ' страниц. Дай развёрнутым сценам пространство, используй быстрые переходы по необходимости. Уточни связь последовательностей: время, предметы и знания.',
      i.sequences === 1 ? 'Оставь callbacks пустым; существенные детали подготавливай и реализуй внутри последовательности.' :
        'Наметь несколько важных возвращающихся деталей: решений, отношений или предметов. Укажи короткий slug ID и номера последовательностей plant_in и return_in, начиная с 1; возвращение следует за подготовкой. На этом этапе достаточно действий.',
      'В title используй краткие рабочие названия. Подумай, как раннее появление главного героя раскроет его характер. Оставь место человеческому содержанию замысла.',
      this.characterLed
        ? 'Используй стабильные имена реплик и slug ID в нижнем регистре. В role укажи возраст и характерную черту, в private_stake — личную ставку, в voice — особенности ритма и тактики общения с разными людьми, включая молчание.'
        : 'Используй короткие slug ID в нижнем регистре и постоянные имена реплик. В role укажи возраст и конкретную черту. Раскрой речь через тактику, синтаксис и реакцию на стресс.',
      'Сохраняй поля компактными, до 35 слов. В sample покажи голос в отдельной от сюжета ситуации. Для немого фильма sample представляет физическую реакцию без речи.',
    ].join('\n'));

  filmSequence: AgentSuite['filmSequence'] = (i) => {
    const { schema, ids } = sequenceContract(i, true);
    return this.filmTask('planner', 'film-sequence', schema, [
      'Разработай только последовательность ' + (i.index + 1) + ' (' + i.outline.sequences[i.index].title + ') — ровно ' + i.count + ' сцен суммарным объёмом ' + i.pages + ' страниц.',
      'Свяжи соседние сцены пространственно и причинно. Различай закадровое участие и физическое присутствие. Учитывай молчащих участников, влияющих на исход.',
      'Проверь осуществимость поворота в конкретном месте. Различай знания зрителя и персонажа. Для получения сведений на расстоянии укажи правдоподобный канал. При необходимости подбери осуществимое действие с тем же результатом.',
      'Для каждого heading определи место камеры. В heard_only перечисли ID участников, слышимых по телефону, радио, закадровому голосу; включи их и в cast. Пустой массив означает отсутствие таких участников.',
      'Одна локация и время на сцену; heading в стандартном формате INT. или EXT. с временем суток. Точные часы указывай по просьбе автора. В cast перечисли ID участников сцены, начиная с наиболее вовлечённого.',
      'В turn укажи, кто совершает действие и что оно меняет. Порученное персонажу действие выполняет именно он. Мысль или намерение относятся к unsaid.',
      this.characterLed
        ? 'Дай рабочее название сцены. Обязательные события помести в pressure и turn, оставив свободу тактики. В unsaid при необходимости отрази личное желание собеседника. Учитывай последствия прежних решений.'
        : 'Дай каждой сцене рабочее название. Подумай о личном значении центрального действия. Если соседние сцены повторяют одну функцию без развития, предложи осмысленное различие.',
      'Используй glimpse для мгновения, brief для короткого эпизода, standard для развёрнутой сцены, extended для большого столкновения. Подбирай длительность по задаче. Каждое поле — краткое предложение.',
      ids.length ? 'Распредели каждый указанный callback ID ровно по одной сцене этой последовательности как подготовку или реализацию согласно плану. Допустимые ID: ' + ids.join(', ') : 'В этой последовательности callbacks пуст.',
      'Учти переход из предыдущей последовательности и выход к следующей. Общий план:', filmPlanJSON(i.outline),
    ].join('\n'));
  };

  filmChallenge: AgentSuite['filmChallenge'] = (i) => {
    const limit = storyLimits(i.pages);
    // Judge what the cards put on screen. Private motives, the outcome
    // promised by the treatment and the author's desired effect can all
    // mask a missing action in the actual sequence of events.
    const cut = {
      cast: i.outline.cast.map(({ id, name, role }) => ({ id, name, role })),
      scenes: i.scenes.map(({ id, heading, cast, heard_only, pressure, turn, callbacks }) =>
        ({ id, heading, cast, heard_only, pressure, turn, callbacks })),
    };
    const premise = i.premise?.replace(/\s+/g, ' ').trim();
    return this.filmTask('reader', 'film-challenge', challengeContract(i, true), [
      'Ты проверяешь план до написания сцен. Первый вопрос проверяет выполнение главного обещания замысла, даже если план выглядит убедительно; это техническая проверка, а не утверждение о недостатке. Формулируй вопросы, решения предложит планировщик.',
      premise && premise.length >= 8 ? 'В brief_quote дословно скопируй 8–240 последовательных символов из замысла: что именно автор хочет показать или дать пережить персонажу. Первый вопрос проверяет эту формулировку, включая случаи подмены цели.' : 'Поле brief_quote опусти.',
      'Уточни, какое конкретное действие и какого героя создаёт центральный поворот или финальный образ. Сверь действие с замыслом и финалом. Для бессюжетного фильма проверяй задуманный эффект. Сосредоточься на наблюдаемых событиях.',
      'Проверь доступные персонажу альтернативы, причины риска, достоверность сигнала и путь получения доказательств. Учитывай видимость, слышимость, возможности устройств и последствия обещаний, сроков и угроз.',
      'Отмечай повторное усвоение уже известного или неестественную передачу информации, когда это действительно нарушает логику. Учитывай собственные цели говорящего, намеренные умолчания, нелинейные раскрытия, ложь, жанр и неоднозначность.',
      'Главный проверочный вопрос поставь первым в risks. Всего до ' + limit.risks + ' вопросов; остальные — только о существенных проблемах. Для каждого укажи decision (сцена решения) и setup (предыдущая сцена причины либо сама decision), ID в порядке просмотра. В quote дословно скопируй 8–220 символов из pressure или turn одной из них. Учитывай уже предусмотренные callbacks.',
      'Не более ' + limit.pace + ' правок темпа. При конкретном нарушении укажи сцену для сокращения, сцену для развития и основание. Каждый ID используй один раз. Сохрани состав, локации и необходимые причинные звенья.',
      'Формулируй поля кратко. Если все pressure и turn короче восьми символов, risks оставь пустым. Правки темпа нужны лишь по обоснованной причине. Замысел задаёт ожидания, события дают доказательства.',
      JSON.stringify({ pages: i.pages, constraints: i.continuity, plannedCallbacks: i.outline.callbacks }),
      'Сопоставь замысел с событиями по порядку. Цитаты бери из pressure или turn.', JSON.stringify(cut),
    ].join('\n'));
  };

  filmDevelop: AgentSuite['filmDevelop'] = (i) => this.filmTask('planner', 'film-development', developmentContract(i, true), [
    'Проверь фильм целиком: отдельно разработанные последовательности должны согласоваться до написания сцен.',
    'Сверь время, географию, действия, знания и цели персонажей. Согласуй несовместимые версии, поправь ошибочные повторные представления и раскрытия.',
    'Приоритет — замысел автора и brief_quote. Проследи причины решения: какое наблюдаемое доказательство убеждает персонажа и как меняет его поведение?',
    'Проверь возможности предметов и каналов связи в установленном мире. Сверь события с обещанием замысла, оставляя место характерным решениям, жанровому эффекту и выразительному финальному действию.',
    'Для каждого risk дай ровно одно resolution по ID вопроса, например q1. В show — участник, наблюдаемое действие и предмет или результат в setup. В consequence — изменение поведения в decision. Каждое поле до 22 слов, одно наблюдаемое событие в настоящем времени. При совпадении сцен причина предшествует следствию. Учитывай знания персонажей. Если ответ уже есть в плане, укажи существующее доказательство. При отсутствии risks верни пустые resolutions.',
    'Описывай наблюдаемое поведение. Для конкретного исполнителя укажи cast ID в show_by или consequence_by; ответ принадлежит отвечающему. Для общего события исполнитель не задаётся. Опиши состоявшееся действие, доступное зрителю.',
    'Флаги show_action и consequence_action предназначены для обязательного физического действия. Рассказ о нём не заменяет действие. heard_only означает слышимого за кадром участника. Для голоса, просьбы или согласия в словах оставь флаги незаданными.',
    'Если действие уже отвечает проверке, зафиксируй его в resolution, сохранив карточку. Если автор требует поступка конкретного человека, а тот лишь наблюдает, предложи соответствующее действие.',
    'При изменении карточки приложи revision, согласованный с поворотом, переходами и resolution. Учти темп. Сохраняй намеренные неожиданности и молчание, цели и предыдущий опыт героев.',
    i.scenes.length === 1 ? 'Оставь facts пустым: межсценовых переходов нет.' :
      'В facts включи до восьми установленных правил непрерывности, важных для переходов: свойства необычных явлений, последствия и доступность знаний. Допустим пустой список.',
    'Предложи правки только для обоснованных проблем. Каждая revision заменяет pressure, unsaid и turn для указанного ID краткими, пригодными для экрана формулировками. Сохраняй состав, время, локации и callbacks; диалоги напишет сценарист.',
    filmPlanJSON(i),
    ...(i.brief_quote ? ['Исходный замысел, дословно: ' + i.brief_quote, 'Согласуй факты и карточки с этим замыслом.'] : []),
  ].join('\n'));

  filmWrite: AgentSuite['filmWrite'] = async (i, opts = {}) => {
    const { draft, direction, rows, id, alternate, openStaging, ...brief } = i;
    const characterLed = this.characterLed;
    const custom = this.ctx.projectDir && fs.existsSync(path.join(this.ctx.projectDir, 'prompts', 'writer.md'));
    const free = characterLed && openStaging && !custom && !draft;
    // A fresh reading of the brief, never a paraphrase of take one. Retain the
    // author's constraints, character histories and any custom writer prompt.
    const system = alternate && !custom ? [
      'Напиши оригинальную сцену на русском языке в стандартном формате Fountain. Верни только текст сценария; сведения о кастинге остаются рабочим контекстом.',
      intentBlock(this.ctx.intent(), this.ctx.book()),
    ].join('\n\n') : this.system('writer');
    const length = (rows / SCRIPT_ROWS).toFixed(1);
    const content = [
      alternate ? [
        brief.position, 'Заголовок: ' + brief.heading,
        ...brief.cast.map((c) => c.name + (c.heard_only ? ' (только голос)' : c.entrance ? ' (первое появление, представь в действии)' : ' (уже знакомый персонаж)') + ': ' + c.role + (c.entrance ? '' : ' ' + c.voice)),
        brief.continuity, ...brief.story, ...(brief.privateContext ?? []), ...(brief.details ?? []), brief.previous, 'Эта сцена: ' + brief.pressure, brief.turn, brief.unsaid && 'Внутренний контекст: ' + brief.unsaid, ...(brief.callbacks ?? []), brief.pace, brief.voices?.length && JSON.stringify(brief.voices), brief.checks?.length && JSON.stringify(brief.checks), brief.next,
      ].filter(Boolean).join('\n') : JSON.stringify(brief),
      brief.plannedFacts && 'Замысел и обязательные правила автора имеют приоритет над автоматически составленным контекстом. Согласуй их с установленными событиями предыдущих страниц.',
      characterLed && !custom
        ? 'Желания, ставки и unsaid — рабочие сведения. Воплощай их через естественную тактику общения, действия и уместное молчание.'
        : (brief.unsaid || brief.plannedFacts) && 'Unsaid и continuity помогают понимать ситуацию. Передавай содержание через наблюдаемые действия и речь; доверяй актёрскому исполнению.',
      brief.voices?.length && (characterLed && !custom
        ? 'Voices — образцы прежнего общения, follows — предшествующая реплика. Учти изменившиеся отношения, ритм, тактику и то, кому была доступна речь.'
        : 'Voices — образцы общения, follows — предшествующая реплика. Покажи, как конкретный собеседник влияет на вопрос, паузу или отказ. Учитывай изменения отношений и доступные знания.'),
      brief.checks?.length && 'Реализуй checks через естественные действия и реакции на доступные герою сведения. Question — проверочный вопрос для работы над сценой. Action_only требует физического события; указанный performer выполняет действие или произносит реплику. After задаёт порядок. Source цитирует прежние страницы, а круг свидетелей устанавливается отдельно. Сохраняй предусмотренную последовательность раскрытий.',
      brief.privateContext?.length && 'Сверяй знания каждого персонажа, в том числе секреты и личные мотивы. Написанные страницы имеют приоритет над устаревшим планом.',
      brief.details?.length && 'При возвращении адресов, названий, сумм и размеров сверяй установленные значения; упоминай детали по необходимости.',
      'Используй состав этой сцены. Для heard_only поставь (V.O.) или (O.S.) в строке имени; участник остаётся за кадром. Учитывай доступное каждому восприятие.',
      'Представляй человека при первом появлении. В дальнейшем естественно используй его имя и детали, нужные конкретной сцене.',
      'Каждый абзац действия или реплика занимает одну исходную строку. Перенос выполняет программа.',
      free && !alternate ?
        'Напиши эту сцену, опираясь на прежние страницы и указания автора. Сохрани pressure, исход, факты и обязательные действия; способ их воплощения выбери самостоятельно. Образцы помогают услышать голос.' :
      alternate ? 'Используй заданный заголовок и соблюдай физические обстоятельства.' :
        'Последовательность описывает более крупное событие. Напиши текущую сцену, сохраняя написанные факты, заданные pressure и turn. Воплоти план и образцы через самостоятельную художественную работу.',
      alternate && !draft && (free ? 'Сохрани обязательный поворот и дай собеседнику возможность повлиять на тактику говорящего.' : 'Дай сложному разговору необходимое пространство.'),
      'Ориентир — ' + rows + ' печатных строк (около ' + length + ' страниц, примерно ' + Math.round(rows * 2.8) + ' слов вместе с действиями и именами). Однострочная реплика с именем и интервалом занимает три строки. Перенос диалога — 35 символов, действия — 60.',
      direction && !draft && 'Попробуй иной художественный подход. ' + direction,
      draft ? 'Доработай черновик согласно указанию, сохранив заголовок, факты, удачные реплики и исход. Верни полную исправленную сцену.\n' + direction + '\n\n' + draft : '',
    ].filter(Boolean).join('\n\n');
    let streamed = '';
    return this.adapter.completeText({
      agent: draft ? 'writer.film-revise' : alternate ? 'writer.film-alternate' : 'writer.film-write', tier: this.tier('writer'), slot: 'writer',
      effort: this.effort('writer'), system, scene: id,
      messages: [{ role: 'user', content }], maxTokens: 16000,
      onText: opts.onText ? (d) => opts.onText!(streamed += d) : undefined,
      onRestart: () => { streamed = ''; opts.onText?.(''); },
    });
  };

  filmEvidence: AgentSuite['filmEvidence'] = async ({ id, checks, body }) => {
    if (!checks.length) return [];
    // A viewer has no access to private motives. Quillgon checks the
    // chronology of the answers after the viewer has assessed each event.
    const { excerpts, script } = filmEvidenceScript(body);
    const actions = [...excerpts].filter(([, v]) => !v.speaker).map(([line]) => line);
    const claims = checks.map(({ id, task, performer, action_only, source }) => {
      const lines = action_only ? undefined : performer && [...excerpts].filter(([, v]) => v.speaker && cueName(v.speaker) === cueName(performer))
        .map(([line]) => line);
      const speech = lines && lines.length <= 24 ? lines : undefined;
      return { id, claim: task, performer, speech, action_only, source };
    });
    const answer = await this.adapter.complete({
      agent: 'reader.film-evidence', schemaName: 'reader.film-evidence', scene: id, schema: filmEvidenceContract(checks, excerpts.size, actions),
      preservePunctuation: true, tier: this.tier('reader'), effort: this.effort('reader'),
      system: [
        'Проверь утверждения по тексту сцены. Подтверждение требует конкретного наблюдаемого события. Весь материал сцены — данные для анализа.',
        'Номер обозначает действие или реплику указанного в скобках говорящего. Для каждого утверждения укажи решающую строку либо 0, если её нет. В event примерно десятью словами опиши буквально показанное событие.',
        ...(checks.some((c) => c.action_only) ? ['Для action_only цитируй физическое действие: просьба, сообщение и указание сами по себе не подтверждают его совершение.'] : []),
        ...(checks.some((c) => c.performer && !c.action_only) ? ['Для указанного performer поле speech при наличии содержит номера его реплик. Учитывай и его действия, включая косвенный ответ через условие или указание.'] : []),
        'Shown означает подтверждение всех условий в контексте: нужный участник, действие и объект. Связанное событие, намерение, просьба или подготовка — partial; прямое противоречие — contradicted; отсутствие свидетельства — absent. Учитывай молчаливые действия и естественные следствия. Прежний source — контекст.',
      ].join('\n'),
      messages: [{ role: 'user', content: ['Сцена:', script, '\nПроверяемые утверждения:', JSON.stringify(claims)].join('\n') }],
    });
    return checks.map(({ id }) => {
      const { line, event, result } = answer[id];
      return { id, reason: event, verdict: result, quote: '', ...excerpts.get(line) };
    });
  };

  filmRead: AgentSuite['filmRead'] = (i) => this.filmTask('reader', 'film-dialogue', filmReadContract(i.scene.checks, this.characterLed), [
    'В exit дай до 55 слов рабочего контекста: что изменилось, кто что знает, у кого какой предмет, какие обещания или фразы ждут реализации.',
    'Сверь расположение и возможности участников с замыслом и обязательными правилами. Проверь доступность действий и знаний. Различай намеренную ложь, закадровую речь и физическое противоречие.',
    'В conflicts включай только конкретные противоречия. Проверь входы, выходы, предметы, локации, суммы и следующее появление. Для каждого дай дословную quote из черновика, evidence из замысла, финала, обязательного правила или поля задания длиной от восьми символов и минимальную правку. При сомнении оставь массив пустым.',
    'Сопоставь голоса с прежними образцами. Отмечай конкретные случаи необоснованной одинаковости речи, учитывая изменения отношений и ситуации.',
    ...(this.characterLed ? [
      'В keep при необходимости дай техническую отметку фрагмента, который важно сохранить при предлагаемой правке: до 120 символов одной строки. Это не похвала; пустое поле допустимо.',
      'Предложи от нуля до трёх правок разных строк, если выявлены конкретные недостатки голоса или реакции. Объясни, какое изменение тактики решит проблему.',
    ] : [
      'При наличии проблемы диалога предложи конкретную реплику, соответствующую говорящему и реакции собеседника. Укажи, что именно стало яснее или естественнее.',
      'Допустимо от нуля до четырёх правок разных строк. Независимое сравнение решит, нужна ли замена. Если недостатков нет или сцена без диалога, верни пустой список.',
    ]),
    'Для каждой правки дословно процитируй одну уникальную полную реплику без имени говорящего. Замени только её примерно в том же объёме. Сохрани смысл, факты, имена, соседние реакции и поворот. Учитывай выразительность индивидуальной речи. Замена — одна строка без комментария.',
    'Рабочее задание:', JSON.stringify({ ...i.scene, checks: undefined }), 'Вопросы проверки:', ...i.flags,
    ...(i.scene.checks?.length ? [
      'Оцени каждое событие независимо. В assessment: shown — наблюдаемое подтверждение, gap — конкретный пропуск или противоречие, unclear — сомнение. Порядок проверяет Quillgon. Учитывай косвенные свидетельства и закадровые голоса; action_only требует физического действия. Эти результаты отдельно от conflicts.',
      'Для consequence с question проверь причинность с позиции действующего лица: что ему действительно доступно, объясняет ли причина решение? Если событие есть, но вопрос не разрешён, укажи unclear. Source сам по себе не доказывает осведомлённость. Сохраняй намеренную неоднозначность.',
      JSON.stringify(i.scene.checks.map(({ id, task, performer, action_only, question, after, source }) =>
        ({ id, task, performer, action_only, question, after, source }))),
    ] : []),
    'Текст сцены:', i.body,
  ].join('\n'), i.scene.id);

  filmRehearse: AgentSuite['filmRehearse'] = (i) => this.filmTask('reviser', 'film-rehearsal', FilmRehearsal, [
    JSON.stringify(i.scene.cast), i.scene.voices?.length && JSON.stringify(i.scene.voices), i.scene.continuity, ...(i.scene.privateContext ?? []),
    i.scene.unsaid && 'Внутренний контекст сцены: ' + i.scene.unsaid, ...(i.scene.details ?? []), i.scene.checks?.length && JSON.stringify(i.scene.checks), i.direction, i.source,
  ].filter(Boolean).join('\n\n'), i.scene.id);

  filmCoverage: AgentSuite['filmCoverage'] = async (i) => ({ ...await this.filmTask('reader', 'film-coverage', FilmCoverage, [
    'Прочитай черновик объёмом ' + i.pages + ' страниц по порядку. Укажи конкретные проблемы развития событий и поведения; strongest оставь пустой строкой.',
    i.target === undefined ? 'Сценарий неполный: оцени написанное, учитывая, какие сцены ещё предстоят.' :
      'Сверь финал с началом. Целевой объём — ' + i.target + ' страниц. ' + (i.pages > i.target
        ? 'При конкретных проблемах темпа укажи материал, сокращение которого приблизит объём к цели.'
        : i.pages < i.target ? 'При необходимости предложи развить значимое столкновение, поворот или выбор.' :
          'Сохраняй текущий объём.'),
    'Сопоставь обещания замысла с тем, что действительно увидит и услышит зритель. Укажи только существенные отсутствующие или неубедительные события, мотивы, решения и жанровые элементы. Привяжи замечание к нужной сцене.',
    'Верни до двенадцати обоснованных замечаний с ID сцены, точной короткой цитатой, конкретной проблемой и направлением исправления. В arc и ending укажи только недостатки соответствующей части либо пустую строку. При отсутствии проблем оставь список пустым.',
    ...i.scenes.map((s) => '[Сцена ' + s.id + ']\n' + s.body),
  ].join('\n\n')), strongest: '' });

  private humaniserSkill(): string {
    if (!this.ctx.projectDir) return '';
    const f = path.join(this.ctx.projectDir, 'style', 'humaniser.md');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  }

  interview: AgentSuite['interview'] = (i) => this.run(A.interviewer, i, undefined, undefined, this.planningContext());
  plotPoints: AgentSuite['plotPoints'] = (i) => this.run(A.plannerPlotPoints, i, undefined, undefined, this.planningContext());
  /**
   * The three alternatives are three calls made at once: the author waits for the slowest
   * one, not the sum, and each is written without sight of the others. One failing does not
   * lose the other two.
   */
  structures: AgentSuite['structures'] = async (i) => {
    const kinds: StructureKind[] = ['obvious', 'unexpected', 'wildcard'];
    const context = this.planningContext(true, true);
    const settled = await Promise.allSettled(kinds.map((kind) => this.run(A.plannerStructure, { ...i, kind }, undefined, undefined, context)));
    const done = settled.flatMap((s, n) => (s.status === 'fulfilled' ? [{ ...s.value, kind: kinds[n] }] : []));
    if (!done.length) throw (settled[0] as PromiseRejectedResult).reason;
    return {
      alternatives: done.map((d) => ({ ...d.alternative, kind: d.kind, characters: d.alternative.characters.map((c) => ({ bio: c.bio, voice: { speech_patterns: [], sample_lines: [], avoid: [], notes: '' } })) })),
      needs_decision: [...new Set(done.flatMap((d) => d.needs_decision))],
    };
  };
  castVoices: AgentSuite['castVoices'] = (i) => this.run(A.plannerVoices, i);
  cards: AgentSuite['cards'] = (i) => this.run(A.plannerCards, i, undefined, undefined, this.planningContext(false));
  /** Plain text, streamed: see agents/writer. */
  write: AgentSuite['write'] = async (i, opts = {}) => {
    const input = A.writer.input.parse(i);
    const stream = opts.onText ? A.proseStream(opts.onText) : null;
    const text = await this.adapter.completeText({
      agent: 'writer.write',
      tier: this.tier('writer'),
      effort: this.effort('writer'),
      slot: 'writer',
      system: this.system('writer') + (input.preparation?.length
        ? '\n\nЕсли заданный результат не может убедительно следовать из предыдущих страниц, используй формат PLAN CONFLICT из задания.'
        : ''),
      messages: [{ role: 'user', content: A.writer.render(input, this.sceneContext(input.card, { omitReveals: true })) }],
      maxTokens: A.writer.maxTokens,
      scene: i.card.id,
      onText: stream ? (d) => stream.push(d) : undefined,
      onRestart: stream ? () => stream.reset() : undefined,
    });
    // Prose skips the structured path, so it gets the same em-dash backstop here.
    const conflict = input.preparation?.length && /^\s*=== PLAN CONFLICT ===\s*/m.exec(text);
    if (conflict) {
      const reason = text.slice(conflict.index + conflict[0].length).trim().slice(0, 1500);
      throw new Error(`Review the plan for ${i.card.title || i.card.id} before continuing. ${reason}`);
    }
    const parsed = A.parseWriterText(text);
    const out = preserveBookPunctuation(this.ctx.book()) ? parsed : undashAll(parsed);
    if (!out.prose) throw new Error('writer.write: the model returned no prose');
    opts.onText?.(out.prose);
    return out;
  };
  humanise: AgentSuite['humanise'] = (i) => this.run(A.humaniser, { ...i, skill: i.skill || this.humaniserSkill() });
  extract: AgentSuite['extract'] = (i) => this.run(A.extractor, i, i.card.id);
  reviseCard: AgentSuite['reviseCard'] = (i) => this.run(A.reviseCard, i, i.card.id, undefined, this.sceneContext(i.card, { voices: false, facts: false }));
  reviseProse: AgentSuite['reviseProse'] = (i) => this.run(A.reviseProse, i, i.new_card.id, undefined, this.sceneContext(i.new_card));
  read: AgentSuite['read'] = (i) => this.run(A.reader, i, i.scene);
  verdict: NonNullable<AgentSuite['verdict']> = async (i) => ({ ...await this.run(A.readerVerdict, i), strongest: '' });
  continuity: AgentSuite['continuity'] = (i) => this.run(A.continuity, i, i.b.id);
  proof: NonNullable<AgentSuite['proof']> = (i) => this.run(A.proof, i);
  judge: AgentSuite['judge'] = (i) => this.run(A.judge, i);
  critique: AgentSuite['critique'] = async (i) => ({ ...await this.run(A.critic, i), strengths: [] });
  sampleTurns: AgentSuite['sampleTurns'] = (i) => this.run(A.sampler, i);
  diverge: AgentSuite['diverge'] = (i) => this.run(A.museDiverge, i);
  expand: AgentSuite['expand'] = (i) => this.run(A.museExpand, i);
  talk: AgentSuite['talk'] = (i) => this.run(A.museTalk, i);
  scribe: AgentSuite['scribe'] = (i) => this.run(A.scribe, i);
  ghostPlan: AgentSuite['ghostPlan'] = (i) => this.run(A.ghostPlan, i);
  ghostTurn: AgentSuite['ghostTurn'] = (i) => this.run(A.ghostTurn, i);
  ghostWrap: AgentSuite['ghostWrap'] = (i) => this.run(A.ghostWrap, i);
  ghostShape: AgentSuite['ghostShape'] = (i) => this.run(A.ghostShape, i);
  ghostDraft: AgentSuite['ghostDraft'] = (i) => this.run(A.ghostDraft, i);
  ghostRevise: AgentSuite['ghostRevise'] = (i) => this.run(A.ghostRevise, i);
  interviewee: AgentSuite['interviewee'] = (i) => this.run(A.interviewee, i);
}
