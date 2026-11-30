import { Button } from '@astryxdesign/core/Button';
import { useEffect, useRef } from 'react';

/** Day switcher: a horizontally scrolling row that snaps to each day and keeps the selected day in view. */
export function DayTabs({ days, day, dayLabel, onDay }: { days: string[]; day: string; dayLabel: (d: string) => string; onDay: (d: string) => void }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    row.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [day]);
  return (
    <div className="chips day-chips scroll-row" role="tablist" aria-label="表示する日" ref={row}>
      {days.map((d) => (
        <Button label={dayLabel(d)} variant={d === day ? 'primary' : 'secondary'} key={d} role="tab" aria-selected={d === day} onClick={() => onDay(d)} />
      ))}
    </div>
  );
}
