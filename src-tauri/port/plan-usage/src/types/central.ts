


export type CentralKind = 'global' | 'room' | 'project';


export interface SessionCentralMarker {
  centralId: string;
  kind: CentralKind;
  scopeRef: string | null;
}


export interface CentralLaunchRequest {
  kind: CentralKind;
  scopeRef?: string | null;
  centralId?: string;
}


export interface CentralSummary {
  centralId: string;
  kind: CentralKind;
  scopeRef: string | null;
  cli: 'claude' | 'codex';
  sessionId: string | null;
  toolsets: string[];
  createdAt: number;
  
  workerCount: number;
}
