import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { loadPref, savePref } from '../lib/util';
import '../styles/scene-workspace.css';

const DEFAULT_WIDTH = 520;
const PREF = 'sceneInspectorWidth';
const clamp = (value: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, value)));

/** Keep the resize handle outside both scrolling panes. Width is a local UI preference. */
export function SceneWorkspace({ children, inspector, focus, notesOpen }: {
  children: ReactNode;
  inspector: boolean;
  focus: boolean;
  notesOpen: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [preferred, setPreferred] = useState(() => {
    const saved = loadPref<unknown>(PREF, DEFAULT_WIDTH);
    return typeof saved === 'number' && Number.isFinite(saved) ? clamp(saved, 180, 800) : DEFAULT_WIDTH;
  });
  const [bounds, setBounds] = useState({ min: 320, max: 800, overlay: false });
  const [dragging, setDragging] = useState(false);
  const open = inspector && !focus;
  const notes = notesOpen && !focus;
  const width = clamp(preferred, bounds.min, bounds.max);
  const currentWidth = useRef(width);
  currentWidth.current = width;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      const available = element.getBoundingClientRect().width;
      const overlay = window.innerWidth <= 980 || (notes && window.innerWidth <= 1100) || available < 640 + (notes ? 300 : 0);
      const max = Math.min(800, Math.max(180, Math.floor(available - (overlay ? 24 : 320 + (notes ? 300 : 0)))));
      const min = Math.min(320, max);
      setBounds(previous => previous.min === min && previous.max === max && previous.overlay === overlay ? previous : { min, max, overlay });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [notes]);

  const resize = (next: number, persist = true) => {
    const value = clamp(next, bounds.min, bounds.max);
    currentWidth.current = value;
    setPreferred(value);
    if (persist) savePref(PREF, value);
  };
  const finish = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    savePref(PREF, currentWidth.current);
  };
  const reset = () => { setPreferred(DEFAULT_WIDTH); savePref(PREF, DEFAULT_WIDTH); };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = event.key === 'ArrowLeft' ? width + 24 : event.key === 'ArrowRight' ? width - 24
      : event.key === 'Home' ? bounds.min : event.key === 'End' ? bounds.max : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    resize(next);
  };
  const overlay = bounds.overlay && (open || notes);
  const columns = overlay ? 'minmax(0, 1fr)' : `minmax(0, 1fr)${notes ? ' 300px' : ''}${open ? ` ${width}px` : ''}`;

  return <div ref={root}
    className={`editor scene-workspace${focus ? ' focus' : ''}${open ? ' inspector-open' : ''}${notes ? ' notes-open' : ''}${overlay ? ' inspector-overlay' : ''}${dragging ? ' resizing-plan' : ''}`}
    style={{ gridTemplateColumns: columns, '--scene-inspector-width': `${width}px` } as CSSProperties}>
    {children}
    {open && <div className="scene-plan-divider" role="separator" tabIndex={0}
      aria-label="Ширина плана сцены" aria-orientation="vertical" aria-controls="scene-inspector"
      aria-valuemin={bounds.min} aria-valuemax={bounds.max} aria-valuenow={width} aria-valuetext={`${width} пикселей`}
      title="Потяните границу, чтобы изменить ширину плана. Двойной щелчок — стандартная ширина."
      onKeyDown={onKeyDown} onDoubleClick={reset}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag.current = { pointerId: event.pointerId, x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) resize(start.width + start.x - event.clientX, false);
      }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />}
  </div>;
}
