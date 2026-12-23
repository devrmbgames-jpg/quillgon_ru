import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react';
import { Button } from './ui';
import '../styles/scene-beats-editor.css';

type Beat = { id: string; text: string };
type Focus = { id: string; start?: number; end?: number; direction?: 'forward' | 'backward' | 'none' };
type Props = { items: string[]; onChange: (items: string[]) => void; disabled?: boolean };

/** Local row identities keep duplicate/empty beats and their text selections
 * distinct. The persisted card remains an ordered array of plain strings. */
export function SceneBeatsEditor({ items, onChange, disabled = false }: Props) {
  const prefix = useId();
  const serial = useRef(0);
  const makeBeat = (text: string): Beat => ({ id: `${prefix}-${serial.current++}`, text });
  const [rows, setRows] = useState<Beat[]>(() => items.map(makeBeat));
  const [previousItems, setPreviousItems] = useState(items);
  const [announcement, setAnnouncement] = useState('');
  const fields = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingFocus = useRef<Focus | null>(null);
  const firstInsert = useRef<HTMLButtonElement>(null);
  const focusFirstInsert = useRef(false);
  const hintId = `${prefix}-hint`;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // An external reset (Cancel, a new card) replaces the row identities. A parent
  // echo of our own edit, including a cloned array, retains the same DOM nodes.
  if (previousItems !== items) {
    setPreviousItems(items);
    if (rows.length !== items.length || rows.some((row, i) => row.text !== items[i])) {
      pendingFocus.current = null;
      setRows(items.map(makeBeat));
    }
  }

  useLayoutEffect(() => {
    const wanted = pendingFocus.current;
    pendingFocus.current = null;
    if (disabled) { focusFirstInsert.current = false; return; }
    if (wanted) {
      const field = fields.current.get(wanted.id);
      if (field) {
        field.focus();
        if (wanted.start !== undefined) field.setSelectionRange(wanted.start, wanted.end ?? wanted.start, wanted.direction);
      }
    } else if (focusFirstInsert.current) {
      focusFirstInsert.current = false;
      firstInsert.current?.focus();
    }
  }, [rows, disabled]);

  const publish = (next: Beat[]) => {
    if (disabled) return;
    setRows(next);
    onChange(next.map(row => row.text));
  };
  const insert = (index: number) => {
    if (disabled) return;
    const row = makeBeat('');
    pendingFocus.current = { id: row.id, start: 0 };
    publish([...rows.slice(0, index), row, ...rows.slice(index)]);
    setAnnouncement(`Добавлен шаг ${index + 1}.`);
  };
  const move = (from: number, to: number, focus = false) => {
    if (disabled || from < 0 || to < 0 || from >= rows.length || to >= rows.length || from === to) return;
    if (focus) {
      const field = fields.current.get(rows[from].id);
      pendingFocus.current = { id: rows[from].id, start: field?.selectionStart, end: field?.selectionEnd, direction: field?.selectionDirection };
    }
    publish(arrayMove(rows, from, to));
    setAnnouncement(`Шаг ${from + 1} перемещён на позицию ${to + 1}.`);
  };
  const remove = (index: number) => {
    if (disabled) return;
    const next = rows.filter((_, i) => i !== index);
    const target = next[Math.min(index, next.length - 1)];
    if (target) pendingFocus.current = { id: target.id };
    else focusFirstInsert.current = true;
    publish(next);
    setAnnouncement(`Шаг ${index + 1} удалён.`);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    move(rows.findIndex(row => row.id === active.id), rows.findIndex(row => row.id === over.id));
  };
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if (disabled || event.nativeEvent.isComposing) return;
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      event.stopPropagation();
      move(index, index + (event.key === 'ArrowUp' ? -1 : 1), true);
    } else if (event.target instanceof HTMLTextAreaElement && event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      insert(index + 1);
    } else if (event.target instanceof HTMLTextAreaElement && event.key === 'Backspace' && !rows[index].text && rows.length > 1) {
      event.preventDefault();
      remove(index);
    }
  };

  return (
    <div className="scene-beats-editor">
      <p className="scene-beats-editor__hint" id={hintId}>Перетаскивайте шаги за ручку или используйте стрелки. Enter — вставить шаг; Alt + ↑ / ↓ — переместить.</p>
      <Button ref={firstInsert} type="button" size="sm" variant="ghost" icon={<Plus />} disabled={disabled} onClick={() => insert(0)} aria-label={rows.length ? 'Вставить шаг в начало' : 'Добавить шаг'}>
        {rows.length ? 'Вставить шаг в начало' : 'Добавить шаг'}
      </Button>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} accessibility={{
        screenReaderInstructions: { draggable: 'Нажмите пробел, чтобы взять шаг, стрелки вверх и вниз — чтобы переместить, пробел — чтобы отпустить, Escape — чтобы отменить.' },
        announcements: {
          onDragStart: ({ active }) => `Выбран шаг ${rows.findIndex(row => row.id === active.id) + 1}.`,
          onDragOver: ({ over }) => over ? `Позиция ${rows.findIndex(row => row.id === over.id) + 1}.` : 'За пределами списка шагов.',
          onDragEnd: ({ over }) => over ? `Шаг перемещён на позицию ${rows.findIndex(row => row.id === over.id) + 1}.` : 'Перемещение отменено.',
          onDragCancel: () => 'Перемещение отменено.',
        },
      }}>
        <SortableContext items={rows.map(row => row.id)} strategy={verticalListSortingStrategy}>
          <ol className="scene-beats-editor__list" aria-label="Шаги сцены">
            {rows.map((row, index) => <BeatRow key={row.id} row={row} index={index} count={rows.length} disabled={disabled} hintId={hintId}
              inputRef={node => { if (node) fields.current.set(row.id, node); else fields.current.delete(row.id); }}
              onChange={text => publish(rows.map(item => item.id === row.id ? { ...item, text } : item))}
              onKeyDown={event => onKeyDown(event, index)} onMove={direction => move(index, index + direction, true)} onInsert={() => insert(index + 1)} onRemove={() => remove(index)} />)}
          </ol>
        </SortableContext>
      </DndContext>
      <span className="scene-beats-editor__announcement" role="status" aria-live="polite">{announcement}</span>
    </div>
  );
}

function BeatRow({ row, index, count, disabled, hintId, inputRef, onChange, onKeyDown, onMove, onInsert, onRemove }: {
  row: Beat; index: number; count: number; disabled: boolean; hintId: string;
  inputRef: (node: HTMLTextAreaElement | null) => void; onChange: (text: string) => void; onKeyDown: (event: KeyboardEvent) => void;
  onMove: (direction: -1 | 1) => void; onInsert: () => void; onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: row.id, disabled });
  return (
    <li ref={setNodeRef} className={`scene-beats-editor__row${isDragging ? ' is-dragging' : ''}`} data-beat-id={row.id}
      style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, transition }} onKeyDown={onKeyDown}>
      <div className="scene-beats-editor__card">
        <div className="scene-beats-editor__toolbar">
          <Button ref={setActivatorNodeRef} className="scene-beats-editor__handle" {...attributes} {...listeners} type="button" variant="ghost" size="sm" iconOnly icon={<GripVertical />} disabled={disabled}
            tip={`Перетащить шаг ${index + 1}`} aria-roledescription="перемещаемый шаг" />
          <span className="scene-beats-editor__number">Шаг {index + 1}</span>
          <span className="scene-beats-editor__actions">
            <Button type="button" variant="ghost" size="sm" iconOnly icon={<ArrowUp />} disabled={disabled || index === 0} tip={`Переместить шаг ${index + 1} вверх`} onClick={() => onMove(-1)} />
            <Button type="button" variant="ghost" size="sm" iconOnly icon={<ArrowDown />} disabled={disabled || index === count - 1} tip={`Переместить шаг ${index + 1} вниз`} onClick={() => onMove(1)} />
            <Button type="button" variant="ghost" size="sm" iconOnly icon={<X />} disabled={disabled} tip={`Удалить шаг ${index + 1}`} onClick={onRemove} />
          </span>
        </div>
        <textarea ref={inputRef} className="textarea scene-beats-editor__input" aria-label={`Шаг ${index + 1}`} aria-describedby={hintId} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          rows={2} value={row.text} disabled={disabled} onChange={event => onChange(event.target.value)} />
      </div>
      <Button type="button" className="scene-beats-editor__insert" variant="ghost" size="sm" icon={<Plus />} disabled={disabled} aria-label={`Вставить шаг после ${index + 1}`} onClick={onInsert}>Вставить шаг</Button>
    </li>
  );
}
