import type { SceneCard } from '../lib/types';
import { Field } from './ui';

export function SceneLengthField({ value, onChange, disabled }: {
  value: SceneCard['length'];
  onChange: (value: SceneCard['length']) => void;
  disabled?: boolean;
}) {
  return <Field label="Объём сцены" hint={value === 'short'
    ? 'Ориентир 500–900 слов при написании и переработке: сохранить ключевые шаги, голос рассказчика и завершённые шутки; сжать мелкие переходы. Текст не обрезается автоматически.'
    : 'Объём определяется настройками книги. Выбор применяется при следующем написании или переработке сцены.'}>
    <select className="select" aria-label="Объём сцены" value={value ?? 'book'} disabled={disabled}
      onChange={(event) => onChange(event.target.value === 'short' ? 'short' : undefined)}>
      <option value="book">По настройкам книги</option>
      <option value="short">Короткая — 500–900 слов</option>
    </select>
  </Field>;
}
