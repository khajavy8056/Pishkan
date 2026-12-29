import { Input } from './ui';
import { JalaliDateField } from './JalaliDateField';

/**
 * A date *and* a time, with the Persian calendar in front.
 *
 * `JalaliDateField` fixed every plain date on the site, but the screens that
 * schedule something kept an `<input type="datetime-local">`: the office opened
 * it, got a Gregorian grid in which ۱۴۰۶ is not a year, and typed the clock into
 * a control that speaks «mm/dd/yyyy». The value it hands back is still the same
 * `YYYY-MM-DDTHH:mm` string those fields produced — the API, the time zone
 * conversion and the stored data are untouched; only the calendar a human sees
 * changed.
 *
 * The two halves stay together on purpose: a date without a time is a deadline
 * nobody can meet, and a time without a date is a guess.
 */
export interface JalaliDateTimeFieldProps {
  /** `YYYY-MM-DDTHH:mm` (Gregorian ISO, as `datetime-local` produced). */
  value: string | null | undefined;
  onChange: (value: string) => void;
  disabled?: boolean;
  clearable?: boolean;
  /** Minute granularity of the time box (5 by default: nobody schedules at :07). */
  step?: number;
  className?: string;
}

function split(value: string | null | undefined) {
  const raw = String(value ?? '').trim();
  if (!raw) return { date: '', time: '' };
  const [date, time] = raw.split('T');
  return { date: (date ?? '').slice(0, 10), time: (time ?? '').slice(0, 5) };
}

export function JalaliDateTimeField({ value, onChange, disabled, clearable = true, step = 5, className }: JalaliDateTimeFieldProps) {
  const { date, time } = split(value);
  return (
    <div className={`flex flex-wrap items-start gap-2 ${className ?? ''}`}>
      <div className="min-w-[190px] flex-1">
        <JalaliDateField
          value={date}
          onChange={(iso) => onChange(iso ? `${iso}T${time || '09:00'}` : '')}
          disabled={disabled}
          clearable={clearable}
          placeholder="۱۴۰۴/۰۱/۰۱"
        />
      </div>
      <div className="w-[128px] shrink-0">
        <Input
          type="time"
          dir="ltr"
          className="text-left"
          step={step * 60}
          value={time}
          disabled={disabled || !date}
          aria-label="ساعت"
          onChange={(event) => {
            const next = event.target.value.slice(0, 5);
            if (!date) {
              if (!next) return;
              // A time with no date yet: anchor it to today so the box never
              // shows a dangling «۱۲:۳۰» that would be discarded on save.
              const today = new Date().toISOString().slice(0, 10);
              onChange(`${today}T${next}`);
              return;
            }
            onChange(next ? `${date}T${next}` : date);
          }}
        />
      </div>
    </div>
  );
}
