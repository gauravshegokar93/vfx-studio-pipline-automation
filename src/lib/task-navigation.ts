const departmentStages = new Set(['all', '1', '2', '3', '4']);

export function getDepartmentStage(stage: string | null): string {
  return stage && departmentStages.has(stage) ? stage : 'all';
}

export function departmentTaskHref(taskId: number | string, stage: string): string {
  const query = new URLSearchParams({ source: 'department-queue', stage: getDepartmentStage(stage) });
  return `/tasks/${encodeURIComponent(String(taskId))}?${query}`;
}

export type TaskNavSource = 'department-queue' | 'reviews' | 'artist-monitoring' | 'tasks';

export function taskDetailHref(
  taskId: number | string,
  source: TaskNavSource = 'tasks',
  extra?: { stage?: string }
): string {
  const query = new URLSearchParams({ source });
  if (source === 'department-queue' && extra?.stage) {
    query.set('stage', getDepartmentStage(extra.stage));
  }
  return `/tasks/${encodeURIComponent(String(taskId))}?${query}`;
}

// Navigation context only: it never changes authentication or task permissions.
export function taskNavigationContext(query: { get(name: string): string | null }) {
  const source = query.get('source');
  if (source === 'department-queue') {
    return {
      isDepartmentQueue: true,
      source: 'department-queue' as TaskNavSource,
      workbenchHref: `/department-queue?stage=${getDepartmentStage(query.get('stage'))}`,
      backLabel: 'Back to Department Task',
      activePath: '/department-queue',
    };
  }
  if (source === 'reviews') {
    return {
      isDepartmentQueue: false,
      source: 'reviews' as TaskNavSource,
      workbenchHref: '/reviews',
      backLabel: 'Back to Review Queue',
      activePath: '/reviews',
    };
  }
  if (source === 'artist-monitoring') {
    return {
      isDepartmentQueue: false,
      source: 'artist-monitoring' as TaskNavSource,
      workbenchHref: '/artist-monitoring',
      backLabel: 'Back to Artist Monitoring',
      activePath: '/artist-monitoring',
    };
  }
  return {
    isDepartmentQueue: false,
    source: 'tasks' as TaskNavSource,
    workbenchHref: '/tasks',
    backLabel: 'Back to Workbench',
    activePath: undefined,
  };
}
