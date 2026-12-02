import type { InputHTMLAttributes, SelectHTMLAttributes } from 'react';
import { cn } from '../../../lib/utils';

const controlClass =
  'rounded-xl bg-settings-control border border-settings-control-line px-3 py-1.5 text-xs outline-none focus:border-link';

type SettingsTextFieldProps = InputHTMLAttributes<HTMLInputElement> & {
  'aria-label': string;
};

/** Compact text field used by Settings integrations. */
export function SettingsTextField({ className, ...props }: SettingsTextFieldProps) {
  return <input {...props} className={cn(controlClass, className)} />;
}

type SettingsSelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  'aria-label': string;
};

/** Native select keeps OS device and playback lists keyboard accessible. */
export function SettingsSelect({ className, ...props }: SettingsSelectProps) {
  return <select {...props} className={cn(controlClass, className)} />;
}

type SettingsRangeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  'aria-label': string;
};

export function SettingsRange({ className, ...props }: SettingsRangeProps) {
  return <input {...props} type="range" className={cn('w-36 accent-red-500', className)} />;
}
