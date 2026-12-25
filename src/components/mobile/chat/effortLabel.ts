const EFFORT_LABELS: Record<string, string> = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultracode: 'Ultracode',
  minimal: 'Minimal', none: 'None', ultra: 'Ultra',
};

/** A level's name: ours when we know it, else the agent's own word, capitalised (a level shipped later). */
export const effortLabel = (level: string): string => EFFORT_LABELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1);
