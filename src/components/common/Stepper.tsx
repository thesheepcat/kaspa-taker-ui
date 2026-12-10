import { Check, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface Step {
  key: string;
  label: string;
  description?: string;
  state: 'complete' | 'current' | 'upcoming' | 'failed';
}

const SR: Record<Step['state'], string> = {
  complete: 'done',
  current: 'in progress',
  upcoming: 'not started',
  failed: 'stopped here',
};

/** Step-by-step progress of a multi-step flow: the user always sees where they are and what comes next. */
export function Stepper({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <ol
      aria-label={label}
      className="grid gap-2"
      style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
    >
      {steps.map((step, i) => (
        <li
          key={step.key}
          aria-current={step.state === 'current' ? 'step' : undefined}
          className="relative flex flex-col items-center gap-2 text-center"
        >
          {i > 0 && (
            <span
              aria-hidden
              className={cn(
                'absolute top-4 right-1/2 h-0.5 w-full -translate-y-1/2',
                step.state === 'upcoming' ? 'bg-border' : 'bg-primary',
              )}
            />
          )}
          <span
            aria-hidden
            className={cn(
              'relative z-10 flex size-8 items-center justify-center rounded-full border-2 text-sm font-semibold',
              step.state === 'complete' && 'border-primary bg-primary text-primary-foreground',
              step.state === 'current' && 'border-primary bg-background text-foreground ring-4 ring-primary/25',
              step.state === 'upcoming' && 'border-border bg-background text-muted-foreground',
              step.state === 'failed' && 'border-destructive bg-destructive text-white dark:text-background',
            )}
          >
            {step.state === 'complete' ? (
              <Check className="size-4" />
            ) : step.state === 'failed' ? (
              <X className="size-4" />
            ) : (
              i + 1
            )}
          </span>
          <span className={cn('text-sm font-medium', step.state === 'upcoming' && 'text-muted-foreground')}>
            {step.label}
            <span className="sr-only">: {SR[step.state]}</span>
          </span>
          {step.description && (
            <span className="hidden text-xs text-balance text-muted-foreground md:block">{step.description}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
