/**
 * What a swap looks like to the user: the phase (which action panel to show) and the stepper
 * (Quote → Contract → Funding → Payment → Settlement, spec §6). Pure, so it is unit-tested.
 */
import type { SwapRecord } from '@/core/swap/record';
import type { SwapEvent } from '@/core/swap/status';
import { FUNDING_DEADLINE_MARGIN_S, REFUND_GRACE_MS } from '@/core/swap/constants';

export type Phase =
  | 'starting'
  | 'maker_funding'
  | 'confirmations'
  | 'pay'
  | 'do_not_pay'
  | 'user_funding'
  | 'funding_closed'
  | 'redeeming'
  | 'maker_paying'
  | 'refunding'
  | 'settling'
  | 'completed'
  | 'refunded'
  | 'expired'
  | 'failed';

export type StepKey = 'quote' | 'contract' | 'funding' | 'payment' | 'settlement';
export type StepState = 'complete' | 'current' | 'upcoming' | 'failed';

export interface StepView {
  key: StepKey;
  label: string;
  description: string;
  state: StepState;
}

export interface SwapView {
  phase: Phase;
  steps: StepView[];
  /** Short status line, e.g. for the history table. */
  headline: string;
  tone: 'active' | 'action' | 'success' | 'warning' | 'danger';
}

const KEYS: StepKey[] = ['quote', 'contract', 'funding', 'payment', 'settlement'];

const TEXT: Record<SwapRecord['direction'], Record<StepKey, [string, string]>> = {
  sat2kas: {
    quote: ['Quote', 'Price and amounts agreed'],
    contract: ['Contract', 'The maker opens the contract; the app checks it'],
    funding: ['Funding', 'The maker locks the KAS and it confirms'],
    payment: ['Payment', 'You pay the Lightning invoice'],
    settlement: ['Settlement', 'The app claims the KAS for you'],
  },
  kas2sat: {
    quote: ['Quote', 'Price and amounts agreed'],
    contract: ['Contract', 'The maker opens the contract; the app checks it'],
    funding: ['Funding', 'You lock the KAS in the contract'],
    payment: ['Payment', 'The maker pays your Lightning invoice'],
    settlement: ['Settlement', 'The maker claims the KAS'],
  },
};

/** `now` in ms. */
export function phaseOf(r: SwapRecord, ev: SwapEvent | undefined, now: number): Phase {
  switch (r.status) {
    case 'INIT':
      return 'starting';
    case 'COMPLETED':
      return 'completed';
    case 'REFUNDED':
      return 'refunded';
    case 'EXPIRED':
      return 'expired';
    case 'FAILED':
      return 'failed';
    case 'COMPLETING':
      return 'settling';
    case 'REFUNDING':
      return 'refunding';
    case 'FUNDED':
      if (r.direction === 'sat2kas') return 'redeeming';
      // Past lock time + grace the app is sending the refund (the maker can no longer be expected to pay).
      return now >= r.timelockMs + REFUND_GRACE_MS ? 'refunding' : 'maker_paying';
    case 'OPENED':
      if (r.direction === 'kas2sat') {
        // After "fund before" the maker may not pay in time: the app stops asking for funds.
        return now >= r.timelockMs - FUNDING_DEADLINE_MARGIN_S * 1000 ? 'funding_closed' : 'user_funding';
      }
      if (r.readyToPayAt !== undefined) return 'pay';
      if (ev?.status === 'expired') return 'do_not_pay';
      if (ev?.status === 'waiting_confirmations') return 'confirmations';
      return 'maker_funding';
  }
}

/** Index of the step the swap is on (or stopped at). */
function stepIndex(r: SwapRecord, phase: Phase): number {
  switch (phase) {
    case 'starting':
      return 1;
    case 'maker_funding':
    case 'confirmations':
    case 'user_funding':
    case 'funding_closed':
      return 2;
    case 'pay':
    case 'do_not_pay':
    case 'maker_paying':
      return 3;
    case 'redeeming':
    case 'refunding':
    case 'settling':
      return 4;
    case 'completed':
    case 'refunded':
      return 5;
    case 'failed':
      return r.p2shAddress ? 2 : 1;
    case 'expired':
      if (r.direction === 'sat2kas') return r.readyToPayAt !== undefined || r.secret ? 3 : 2;
      return r.fundedSeen ? 3 : 2;
  }
}

const HEADLINE: Record<Phase, [string, SwapView['tone']]> = {
  starting: ['Opening the contract', 'active'],
  maker_funding: ['Waiting for the maker to lock the KAS', 'active'],
  confirmations: ['Waiting for confirmations', 'active'],
  pay: ['Pay the invoice', 'action'],
  do_not_pay: ['Do not pay: too little time left', 'warning'],
  user_funding: ['Fund the contract', 'action'],
  funding_closed: ['Funding closed: do not send KAS', 'warning'],
  redeeming: ['Claiming your KAS', 'active'],
  maker_paying: ['Waiting for the maker to pay', 'active'],
  refunding: ['Refunding your KAS', 'warning'],
  settling: ['Confirming the transaction', 'active'],
  completed: ['Completed', 'success'],
  refunded: ['Refunded', 'warning'],
  expired: ['Expired', 'danger'],
  failed: ['Failed', 'danger'],
};

export function swapView(r: SwapRecord, ev: SwapEvent | undefined, now: number): SwapView {
  const phase = phaseOf(r, ev, now);
  const at = stepIndex(r, phase);
  const stopped = phase === 'failed' || phase === 'expired';
  const steps = KEYS.map((key, i): StepView => {
    const [label, description] = TEXT[r.direction][key];
    let state: StepState = i < at ? 'complete' : i === at ? 'current' : 'upcoming';
    if (stopped && i === at) state = 'failed';
    if (phase === 'refunded' && key === 'payment') state = 'failed';
    return { key, label, description, state };
  });
  if (r.direction === 'kas2sat' && (phase === 'refunding' || phase === 'refunded')) {
    const s = steps[4]!;
    s.label = 'Refund';
    s.description = 'The maker did not pay: your KAS come back to your refund address';
    if (phase === 'refunding') steps[3]!.state = 'failed';
  }
  const [headline, tone] = HEADLINE[phase];
  return { phase, steps, headline, tone };
}
