


export function makeShortTitle(prompt: string): string {
  if (!prompt) return '';
  // Strip leading whitespace and a single common prefix
  let text = prompt.trim().replace(/^(please|can you|could you|help me|i want to|i need to)\s+/i, '');
  if (!text) return '';
  // Take first sentence (up to . ! ? or newline)
  const match = text.match(/^[^\n.!?]{1,60}/);
  if (match) text = match[0].trim();
  if (!text) return '';
  // Capitalize first letter
  return text.charAt(0).toUpperCase() + text.slice(1);
}


const CLONE_FORK_TEMPLATE_RE = /^(?:Clone|Fork) of /;


export function isCloneForkTemplateTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  return CLONE_FORK_TEMPLATE_RE.test(title);
}


export function buildAutoTitle(projectName: string, counter: number, prompt: string): string {
  const shortPrompt = makeShortTitle(prompt);
  return shortPrompt
    ? `${projectName} #${counter} — ${shortPrompt}`
    : `${projectName} — Session #${counter}`;
}
