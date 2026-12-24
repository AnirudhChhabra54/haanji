'use client';

import type { Diet } from '@haanji/commerce';
import { Check, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { ALLERGENS, DIET_OPTIONS, allergenLabel } from '@/lib/options';
import { Button, inputClass } from './ui';

export function DietPicker({ value, onChange }: { value: Diet; onChange(diet: Diet): void }) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Diet</legend>
      <div className="grid grid-cols-2 gap-2">
        {DIET_OPTIONS.map((option) => (
          <label
            key={option.value}
            className="rounded-lg border border-line-strong bg-white px-3 py-2 has-checked:border-cardamom has-checked:bg-cardamom-wash has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-tandoor"
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span className="block text-[15px] font-semibold">{option.label}</span>
            <span className="block text-xs text-walnut">{option.hint}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const same = (a: string, b: string) => allergenLabel(a).toLowerCase() === allergenLabel(b).toLowerCase();

export function AllergenPicker({
  value,
  onChange,
}: {
  value: string[];
  onChange(allergens: string[]): void;
}) {
  const [custom, setCustom] = useState('');
  const has = (allergen: string) => value.some((v) => same(v, allergen));
  const remove = (allergen: string) => onChange(value.filter((v) => !same(v, allergen)));
  const others = value.filter((v) => !ALLERGENS.some((a) => same(a.value, v)));
  const addCustom = () => {
    const allergen = custom.trim().toLowerCase();
    if (allergen && !has(allergen)) onChange([...value, allergen]);
    setCustom('');
  };

  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Allergies</legend>
      <div className="flex flex-wrap gap-2">
        {ALLERGENS.map(({ value: allergen, label }) => (
          <button
            key={allergen}
            type="button"
            aria-pressed={has(allergen)}
            onClick={() => (has(allergen) ? remove(allergen) : onChange([...value, allergen]))}
            className="inline-flex h-9 items-center gap-1 rounded-full border border-line-strong bg-white px-3 text-sm font-medium aria-pressed:border-chili aria-pressed:bg-chili-wash aria-pressed:text-chili"
          >
            {has(allergen) && <Check aria-hidden className="size-3.5" />}
            {label}
          </button>
        ))}
        {others.map((allergen) => (
          <button
            key={allergen}
            type="button"
            aria-label={`Remove ${allergen}`}
            onClick={() => remove(allergen)}
            className="inline-flex h-9 items-center gap-1 rounded-full border border-chili bg-chili-wash px-3 text-sm font-medium text-chili"
          >
            {allergen}
            <X aria-hidden className="size-3.5" />
          </button>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <input
          aria-label="Another allergy"
          placeholder="Another, such as fish or sesame"
          maxLength={60}
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            addCustom();
          }}
          className={inputClass}
        />
        <Button variant="secondary" onClick={addCustom} disabled={!custom.trim()}>
          <Plus aria-hidden className="size-4" />
          Add
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-walnut">
        Menus do not track allergies outside this list. Haanji blocks dishes named after them and
        marks the rest as not listed / unverified.
      </p>
    </fieldset>
  );
}
