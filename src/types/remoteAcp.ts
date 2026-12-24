export type AcpItem = { kind: 'user' | 'agent' | 'tool' | 'status'; text: string };
export type AcpQuestion = {
  id: string;
  title: string;
  detail: string;
  choices: { id: string; label: string }[];
};
export type AcpSnapshot = {
  id: string;
  project: string;
  busy: boolean;
  items: AcpItem[];
  questions: AcpQuestion[];
  revision: number;
};
