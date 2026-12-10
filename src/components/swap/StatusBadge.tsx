import { Badge } from '@/components/ui/badge';
import type { SwapView } from '@/lib/swap-view';
import { cn } from '@/lib/utils';

const TONE: Record<SwapView['tone'], string> = {
  active: 'border-border bg-muted text-foreground',
  action: 'bg-primary text-primary-foreground',
  success: 'bg-success text-success-foreground',
  warning: 'border-warning text-warning',
  danger: 'bg-destructive text-white dark:text-background',
};

export function StatusBadge({ view }: { view: SwapView }) {
  return (
    <Badge variant="outline" className={cn(TONE[view.tone])}>
      {view.headline}
    </Badge>
  );
}
