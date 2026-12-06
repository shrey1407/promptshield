import { useId, type ReactNode } from 'react';

/** A titled group of fields; `role="group"` gives screen readers the context ("Caching, Enabled"). */
export function FieldGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="space-y-3">
      <div id={id} className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">
        {title}
      </div>
      {children}
    </div>
  );
}

function Hint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1 text-[10px] leading-snug text-ink-3">
      {children}
    </p>
  );
}

export function NumberField({
  label,
  value,
  onChange,
  min,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-3">{label}</span>
      <input
        type="number"
        min={min}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="field w-full"
      />
    </label>
  );
}

export function SelectField({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
  hint?: ReactNode;
}) {
  const hintId = useId();
  return (
    <div>
      <label className="block">
        <span className="mb-1 block text-xs text-ink-3">{label}</span>
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={hint ? hintId : undefined}
          className="field w-full"
        >
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </label>
      {hint && <Hint id={hintId}>{hint}</Hint>}
    </div>
  );
}

export function ToggleField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  hint?: ReactNode;
}) {
  const hintId = useId();
  return (
    <div>
      <label className="flex cursor-pointer items-center justify-between gap-2 text-sm text-ink-2">
        <span>{label}</span>
        <input
          type="checkbox"
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={hint ? hintId : undefined}
        />
      </label>
      {hint && <Hint id={hintId}>{hint}</Hint>}
    </div>
  );
}
