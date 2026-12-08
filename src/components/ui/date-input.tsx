'use client';

import { forwardRef, useId, useRef, useState, type ChangeEvent, type InputHTMLAttributes } from 'react';
import { CalendarDays } from 'lucide-react';
import { displayToIsoDate, isoToDisplayDate } from '@/lib/dateFormat';

// Drop-in replacement for <input type="date"> / <input type="datetime-local">
// that always shows DD/MM/YYYY. A native date field is drawn in the browser's
// locale (often MM/DD/YYYY) and can't be told otherwise, so this is a typed
// field with a calendar button. The value going in and out is unchanged
// (YYYY-MM-DD, or YYYY-MM-DDTHH:mm for datetime-local), and onChange receives
// an event whose target has `name` and `value`, so existing handlers keep
// working. A `name` is also submitted through a hidden input for FormData.

type DateInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'onChange'> & {
  type?: 'date' | 'datetime-local';
  value?: string | null;
  defaultValue?: string | null;
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
};

const WIDTH_CLASS = /^(?:[a-z0-9]+:)*(?:w-|min-w-|max-w-|flex-1|flex-auto|grow|basis-|col-span-)/;

function splitValue(value: string, withTime: boolean): { date: string; time: string } {
  const v = String(value || '');
  if (!withTime) return { date: v.slice(0, 10), time: '' };
  const [date = '', time = ''] = v.split('T');
  return { date: date.slice(0, 10), time: time.slice(0, 5) };
}

// Inserts the slashes as the user types digits: 0812 -> 08/12, 08122026 -> 08/12/2026.
function maskTyped(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

export function DateInput({
  type = 'date',
  value,
  defaultValue,
  onChange,
  name,
  id,
  className = '',
  disabled,
  readOnly,
  required,
  min,
  max,
  placeholder,
  onBlur,
  ...rest
}: DateInputProps) {
  const withTime = type === 'datetime-local';
  const controlled = value !== undefined;
  const [innerValue, setInnerValue] = useState(String(defaultValue ?? ''));
  const current = controlled ? String(value ?? '') : innerValue;
  const { date: isoDate, time } = splitValue(current, withTime);

  // What the user is typing; resynced whenever the real value changes.
  const [text, setText] = useState(isoToDisplayDate(isoDate));
  const [syncedFrom, setSyncedFrom] = useState(isoDate);
  if (syncedFrom !== isoDate) {
    setSyncedFrom(isoDate);
    setText(isoToDisplayDate(isoDate));
  }

  const pickerRef = useRef<HTMLInputElement>(null);
  const autoId = useId();
  const inputId = id || autoId;

  const emit = (nextDate: string, nextTime = time) => {
    const next = withTime ? (nextDate ? `${nextDate}T${nextTime || '00:00'}` : '') : nextDate;
    if (!controlled) setInnerValue(next);
    if (onChange) {
      const target = { name: name || '', value: next, type, id: inputId } as unknown as HTMLInputElement;
      onChange({ target, currentTarget: target } as ChangeEvent<HTMLInputElement>);
    }
  };

  const handleTyped = (raw: string) => {
    const masked = maskTyped(raw);
    setText(masked);
    if (masked === '') {
      if (isoDate) emit('');
      return;
    }
    const iso = displayToIsoDate(masked);
    if (iso && iso !== isoDate) emit(iso);
  };

  const openPicker = () => {
    const picker = pickerRef.current;
    if (!picker || disabled || readOnly) return;
    try {
      picker.showPicker();
    } catch {
      picker.focus();
      picker.click();
    }
  };

  const classes = className.split(/\s+/).filter(Boolean);
  const widthClasses = classes.filter((c) => WIDTH_CLASS.test(c));
  const inputClasses = classes.filter((c) => !WIDTH_CLASS.test(c));
  const wrapperClass = `relative ${widthClasses.length ? `${widthClasses.join(' ')} ${withTime ? 'flex' : 'block'}` : withTime ? 'inline-flex' : 'inline-block'}${withTime ? ' gap-2' : ''}`;

  return (
    <span className={wrapperClass}>
      <span className={`relative ${withTime ? 'min-w-0 flex-1' : 'block'}`}>
        <input
          {...rest}
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={placeholder || 'DD/MM/YYYY'}
          value={text}
          disabled={disabled}
          readOnly={readOnly}
          required={required}
          pattern="\d{2}/\d{2}/\d{4}"
          title="Date as DD/MM/YYYY"
          onChange={(e) => handleTyped(e.target.value)}
          onBlur={(e) => {
            // An incomplete or impossible date goes back to the last valid value.
            if (text && !displayToIsoDate(text)) setText(isoToDisplayDate(isoDate));
            onBlur?.(e);
          }}
          className={`${inputClasses.join(' ')} w-full pr-9`}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label="Open calendar"
          onClick={openPicker}
          disabled={disabled || readOnly}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-slate-400 hover:text-slate-600 disabled:opacity-40"
        >
          <CalendarDays className="h-4 w-4" />
        </button>
        <input
          ref={pickerRef}
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          value={isoDate}
          min={typeof min === 'string' ? min.slice(0, 10) : min}
          max={typeof max === 'string' ? max.slice(0, 10) : max}
          onChange={(e) => emit(e.target.value)}
          className="pointer-events-none absolute bottom-0 right-0 h-0 w-0 opacity-0"
        />
      </span>
      {withTime && (
        <input
          type="time"
          aria-label="Time"
          value={time}
          disabled={disabled || !isoDate}
          readOnly={readOnly}
          onChange={(e) => emit(isoDate, e.target.value)}
          className={`${inputClasses.join(' ')} w-32`}
        />
      )}
      {name && <input type="hidden" name={name} value={current} />}
    </span>
  );
}

/**
 * A plain <input> whose type is decided at runtime (field configs, shared
 * form-field components): date types render DateInput, anything else is
 * passed straight through.
 */
export const AnyInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function AnyInput({ type, ...props }, ref) {
  if (type === 'date' || type === 'datetime-local') {
    const { value, defaultValue, ...rest } = props;
    return (
      <DateInput
        {...(rest as Omit<DateInputProps, 'type' | 'value' | 'defaultValue'>)}
        type={type as 'date' | 'datetime-local'}
        value={value === undefined ? undefined : String(value ?? '')}
        defaultValue={defaultValue === undefined ? undefined : String(defaultValue ?? '')}
      />
    );
  }
  return <input ref={ref} type={type} {...props} />;
});

export default DateInput;
