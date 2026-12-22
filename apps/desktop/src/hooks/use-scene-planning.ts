import { useRef, useState } from 'react';
import { post } from '../lib/api';
import { useApp } from '../lib/app';
import type { Snapshot } from '../lib/types';

export function hasSavedChapters(p: Pick<Snapshot, 'structure'>): boolean {
  return p.structure.acts.some((act) => act.chapters.length > 0);
}

/** A saved structure can exist even when the persisted stage is still 'structure'. */
export function canResumeScenePlanning(p: Pick<Snapshot, 'book' | 'structure'>): boolean {
  return p.book.kind === 'novel' && p.book.stage === 'structure' && hasSavedChapters(p);
}

/** Persist the gate before navigating; opening a finished gate is a read-only navigation. */
export function useScenePlanning() {
  const { project: p, refresh, go, fail } = useApp();
  const pending = useRef(false);
  const [continuing, setContinuing] = useState(false);

  const openScenePlans = async () => {
    if (!p || pending.current) return;
    if (!canResumeScenePlanning(p)) {
      if (p.book.stage === 'cards' || p.book.stage === 'prose' || p.book.stage === 'complete')
        go('build', 'cards');
      return;
    }
    pending.current = true;
    setContinuing(true);
    try {
      await post('/pipeline/finish-structure');
      await refresh();
      go('build', 'cards');
    } catch (e) {
      fail('Не удалось перейти к планам сцен')(e);
    } finally {
      pending.current = false;
      setContinuing(false);
    }
  };

  return { continuing, openScenePlans };
}
