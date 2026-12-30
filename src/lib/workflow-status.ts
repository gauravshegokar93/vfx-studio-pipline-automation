export type WorkflowStateCode =
  | 'READY_TO_START'
  | 'IN_PROGRESS'
  | 'LEAD_REVIEW'
  | 'LEAD_KB'
  | 'SUP_REVIEW'
  | 'SUP_KB'
  | 'INTERNAL_APPROVE'
  | 'HOLD'
  | 'INTERNAL_HOLD'
  | 'OMIT'
  | 'CLIENT_REVIEW_PENDING'
  | 'CLIENT_KB'
  | 'FINAL_APPROVE';

export interface WorkflowStateMeta {
  code: WorkflowStateCode;
  label: string;
  badgeClass: string;
  shortLabel: string;
}

export const WORKFLOW_STATE_META: Record<WorkflowStateCode, WorkflowStateMeta> = {
  READY_TO_START: {
    code: 'READY_TO_START',
    label: 'Ready to Start',
    shortLabel: 'Ready',
    badgeClass: 'bg-slate-500/20 text-slate-300 border-slate-500/40',
  },
  IN_PROGRESS: {
    code: 'IN_PROGRESS',
    label: 'In Progress',
    shortLabel: 'In Progress',
    badgeClass: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
  },
  LEAD_REVIEW: {
    code: 'LEAD_REVIEW',
    label: 'Lead Review',
    shortLabel: 'Lead Review',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  },
  LEAD_KB: {
    code: 'LEAD_KB',
    label: 'Lead KB',
    shortLabel: 'Lead KB',
    badgeClass: 'bg-orange-500/20 text-orange-300 border-orange-500/40',
  },
  SUP_REVIEW: {
    code: 'SUP_REVIEW',
    label: 'Sup Review',
    shortLabel: 'Sup Review',
    badgeClass: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
  },
  SUP_KB: {
    code: 'SUP_KB',
    label: 'Sup KB',
    shortLabel: 'Sup KB',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  },
  INTERNAL_APPROVE: {
    code: 'INTERNAL_APPROVE',
    label: 'Internal Approve',
    shortLabel: 'Internal OK',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  HOLD: {
    code: 'HOLD',
    label: 'Hold',
    shortLabel: 'Hold',
    badgeClass: 'bg-zinc-500/25 text-zinc-200 border-zinc-500/50',
  },
  INTERNAL_HOLD: {
    code: 'INTERNAL_HOLD',
    label: 'Internal Hold',
    shortLabel: 'Int. Hold',
    badgeClass: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/40',
  },
  OMIT: {
    code: 'OMIT',
    label: 'Omit',
    shortLabel: 'Omit',
    badgeClass: 'bg-neutral-800/80 text-neutral-400 border-neutral-600/50',
  },
  CLIENT_REVIEW_PENDING: {
    code: 'CLIENT_REVIEW_PENDING',
    label: 'Client Review Pending',
    shortLabel: 'Client Pending',
    badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  },
  CLIENT_KB: {
    code: 'CLIENT_KB',
    label: 'Client KB',
    shortLabel: 'Client KB',
    badgeClass: 'bg-red-500/20 text-red-300 border-red-500/40',
  },
  FINAL_APPROVE: {
    code: 'FINAL_APPROVE',
    label: 'Final Approve',
    shortLabel: 'Final Approve',
    badgeClass: 'bg-teal-500/20 text-teal-300 border-teal-500/40',
  },
};

export const WORKFLOW_STAGE_FILTER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All Workflow Stages' },
  { value: 'READY_TO_START', label: 'Ready to Start' },
  { value: 'IN_PROGRESS', label: 'In Progress' },
  { value: 'LEAD_REVIEW', label: 'Lead Review' },
  { value: 'LEAD_KB', label: 'Lead KB' },
  { value: 'SUP_REVIEW', label: 'Sup Review' },
  { value: 'SUP_KB', label: 'Sup KB' },
  { value: 'INTERNAL_APPROVE', label: 'Internal Approve' },
  { value: 'CLIENT_REVIEW_PENDING', label: 'Client Review Pending' },
  { value: 'CLIENT_KB', label: 'Client KB' },
  { value: 'FINAL_APPROVE', label: 'Final Approve' },
  { value: 'HOLD', label: 'Hold' },
  { value: 'INTERNAL_HOLD', label: 'Internal Hold' },
  { value: 'OMIT', label: 'Omit' },
];

export function getWorkflowStateMeta(code?: string | null, fallbackLabel?: string): WorkflowStateMeta {
  const key = String(code || '').trim().toUpperCase() as WorkflowStateCode;
  if (key && WORKFLOW_STATE_META[key]) {
    return WORKFLOW_STATE_META[key];
  }
  return {
    code: 'READY_TO_START',
    label: fallbackLabel || code || 'Ready to Start',
    shortLabel: fallbackLabel || code || 'Ready',
    badgeClass: 'bg-sidebar-accent text-muted-foreground border-sidebar-border',
  };
}
