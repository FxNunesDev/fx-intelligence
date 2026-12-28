export interface DirectorCooperation {
  sourceId: string;
  targetId: string;
  projectId: string;
  projectPath: string;
  modelKey: string;
  costKind: 'free' | 'paid' | 'codex-plan' | 'claude-plan';
}

export function directorExecutionKey(director: {
  engine: string; modelID: string; providerID?: string; effort: string; ref: unknown; mode: string;
}): string {
  return JSON.stringify([director.engine, director.providerID ?? '', director.modelID, director.effort, director.mode, director.ref]);
}
