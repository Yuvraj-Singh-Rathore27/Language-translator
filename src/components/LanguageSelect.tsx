'use client';

import { LANGUAGES } from '@/lib/languages';

export function LanguageSelect(props: {
  id?: string;
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
  'aria-label'?: string;
}) {
  return (
    <select
      id={props.id}
      value={props.value}
      disabled={props.disabled}
      aria-label={props['aria-label']}
      onChange={(e) => props.onChange(e.target.value)}
    >
      {LANGUAGES.map((l) => (
        <option key={l.code} value={l.code}>
          {l.nativeName === l.name ? l.name : `${l.name} · ${l.nativeName}`}
        </option>
      ))}
    </select>
  );
}
