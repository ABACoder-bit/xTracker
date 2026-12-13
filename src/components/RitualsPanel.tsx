import { useState } from 'react';
import { QuarterlySitDownPanel } from './QuarterlySitDownPanel.tsx';
import { WeekendPlanningPanel } from './WeekendPlanningPanel.tsx';

export function RitualsPanel() {
  const [ritualTab, setRitualTab] = useState<'weekend' | 'quarterly'>('weekend');

  return (
    <div className="ritual-stack">
      <div className="mode-toggle" role="tablist" aria-label="Planning rituals">
        <button
          type="button"
          role="tab"
          aria-selected={ritualTab === 'weekend'}
          className={ritualTab === 'weekend' ? 'btn-toggle active' : 'btn-toggle'}
          onClick={() => setRitualTab('weekend')}
        >
          Weekend Mode
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={ritualTab === 'quarterly'}
          className={ritualTab === 'quarterly' ? 'btn-toggle active' : 'btn-toggle'}
          onClick={() => setRitualTab('quarterly')}
        >
          Quarterly Sit-Down
        </button>
      </div>

      {ritualTab === 'weekend' ? <WeekendPlanningPanel /> : <QuarterlySitDownPanel />}
    </div>
  );
}
