import React from 'react';
import { Check, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

// Every plus clicked so far, stacked. Each card shows the lines that would land, and one button
// adds them all — so three clicks add three changes instead of replacing one another. Nothing is
// written to the résumé until the candidate says so.
export default function RunFixProposal({ proposals = [], onAccept, onDiscard, onDiscardAll }) {
  if (!proposals.length) return null;
  const ready = proposals.filter((proposal) => proposal.outcome === 'ready');

  return (
    <div className="mt-4 rounded-2xl border border-primary/30 bg-primary/5 p-4">
      <p className="text-[13.5px] font-medium leading-snug text-foreground">
        Waiting to be added — {proposals.length} {proposals.length === 1 ? 'change' : 'changes'}
      </p>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
        Nothing is on the résumé yet. Queue as many as you want, then add them together.
      </p>

      <ul className="mt-3 space-y-2.5">
        {proposals.map((proposal, index) => (
          <li key={index} className="rounded-xl border border-border/60 bg-card/60 p-3">
            <div className="flex items-start justify-between gap-3">
              <p className="flex items-start gap-1.5 text-[13px] font-medium leading-snug text-foreground">
                <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                {proposal.fix?.title}
              </p>
              <button
                type="button"
                onClick={() => onDiscard(index)}
                title="Take this one back out of the queue"
                className="shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {proposal.explanation && (
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-foreground/80">{proposal.explanation}</p>
            )}

            {proposal.outcome === 'ready' && (
              <ul className="mt-2 space-y-1.5">
                {proposal.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <p className="text-[12px] font-medium text-muted-foreground">
                      {item.label} · {item.detail}
                    </p>
                    <p className="text-[12.5px] leading-relaxed text-muted-foreground">{item.preview}</p>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {ready.length > 0 && (
          <Button size="sm" className="rounded-full" onClick={onAccept}>
            <Check className="mr-1.5 h-3.5 w-3.5" />
            Add {ready.length === 1 ? 'it' : `all ${ready.length}`} to the résumé
          </Button>
        )}
        <Button size="sm" variant="ghost" className="rounded-full" onClick={onDiscardAll}>
          <X className="mr-1.5 h-3.5 w-3.5" /> Leave {proposals.length === 1 ? 'it' : 'them'}
        </Button>
        <p className="text-[12px] text-muted-foreground">
          Nothing here is invented — every line comes from your own history.
        </p>
      </div>
    </div>
  );
}