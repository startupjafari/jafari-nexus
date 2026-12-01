import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

import { Input } from '../shared/ui/input';
import { Label } from '../shared/ui/label';
import { cn } from '../shared/lib/utils';

/** Labelled form field in StudentHub's style: label, control, then error or hint. */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (id: string) => ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/** StudentHub's Input at the form-field size (`lg`: 32 px, `--control-lg`). */
export function TextInput({
  className,
  size: _size,
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  return <Input size="lg" className={className} {...rest} />;
}
