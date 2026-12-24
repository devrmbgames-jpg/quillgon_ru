import type { SceneCard } from '../lib/types';
import { Field } from './ui';
import '../styles/scene-length-field.css';

export function SceneLengthField({ value, onChange, disabled, compact = false }: {
  value: SceneCard['length'];
  onChange: (value: SceneCard['length']) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const hint = value === 'short'
    ? 'Ориентир 500–900 слов при написании и переработке: сохранить ключевые шаги, голос рассказчика и завершённые шутки; сжать мелкие переходы. Текст не обрезается автоматически.'
    : 'Объём определяется настройками книги. Выбор применяется при следующем написании или переработке сцены.';
  const select = <select className="select" aria-label={compact ? 'Объём сцены в черновике' : 'Объём сцены'} value={value ?? 'book'} disabled={disabled}
      onChange={(event) => onChange(event.target.value === 'short' ? 'short' : undefined)}>
      <option value="book">Обычная — по настройкам книги</option>
      <option value="short">Короткая — 500–900 слов</option>
    </select>;
  if (compact) return <label className="scene-length-compact" title={hint}><span>Объём сцены</span>{select}</label>;
  return <Field label="Объём сцены" hint={hint}>{select}</Field>;
}
