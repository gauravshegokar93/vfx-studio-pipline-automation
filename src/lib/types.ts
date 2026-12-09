
export type Role = 'Super Admin' | 'Admin' | 'Production Head' | 'Department Supervisor' | 'Lead' | 'Artist' | 'QC Artist' | string;

export type PipelineStep = 'Ingest' | 'Prep' | 'Roto' | 'Paint' | 'Matchmove' | 'CG' | 'Comp' | 'QC' | 'Delivery';

export type TaskStatus = 'Not Started' | 'Assigned' | 'In Progress' | 'Pending Review' | 'Client Review' | 'Retake' | 'Approved' | 'Delivered';

export type ReviewStatus = 'Pending' | 'In Review' | 'Changes Requested' | 'Approved';

export type LeaveStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';

export type Priority = 'Low' | 'Medium' | 'High' | 'Critical';

export interface User {
  id: string;
  userId?: string; // from DB
  employeeCode: string;
  name: string;
  fullName?: string;
  username?: string;
  displayName?: string;
  email: string;
  role: Role;
  roleName?: string; // from DB
  designation?: string;
  departmentId: string;
  departmentName?: string; // from DB
  teamId?: string;
  teamName?: string; // from DB
  leadId?: string;
  isActive: boolean;
  IsActive?: boolean; // from DB
  avatarUrl?: string;
  isFirstLogin: boolean;
  permissions?: string[];
  hasDependencies?: boolean;
}

export interface UserCredential {
  id: string;
  userId: string;
  username: string;
  tempPassword?: string;
  lastChangedAt: string;
}

export interface Department {
  id: string;
  name: string;
}

export interface Project {
  id: string;
  projectCode: string;
  projectName: string;
  clientName: string;
  startDate: string;
  endDate: string;
  status: 'Pre-Production' | 'In-Production' | 'Post-Production' | 'Completed' | 'On-Hold';
  thumbnailUrl?: string;
}

export interface Sequence {
  id: string;
  projectId: string;
  sequenceCode: string;
}

export interface Shot {
  id: string;
  projectId: string;
  sequenceId: string;
  shotCode: string; // This is the primary "Shot Name"
  status: string;
  priority: 'Low' | 'Medium' | 'High' | 'Critical';
  dueDate: string;
  description: string;
}

export interface Task {
  id: string;
  shotId: string;
  pipelineStep: PipelineStep;
  taskName: string;
  assignedArtistId: string;
  leadId: string;
  supervisorId: string;
  bidHours: number;
  spentHours: number;
  remainingHours: number;
  status: TaskStatus;
  progress: number; // 0-100
  internalEta: string;
  reviewerId?: string;
  reviewStatus: ReviewStatus;
  latestArtistComment?: string;
  latestLeadComment?: string;
  latestSupComment?: string;
  startDate: string;
  dueDate: string;
  priority: string;
  isTimerRunning?: boolean;
  lastTimerStart?: number;
}

export interface TimeLog {
  id: string;
  taskId: string;
  artistId: string;
  startTime: string;
  endTime?: string;
  totalMinutes: number;
}

export interface Version {
  id: string;
  taskId: string;
  artistId: string;
  versionNumber: number;
  filePath: string;
  reviewStatus: TaskStatus;
  reviewComment?: string;
  createdAt: string;
}

export interface Leave {
  id: string;
  userId: string;
  supervisorId?: string | null;
  userName?: string;
  employeeCode?: string;
  roleName?: string | null;
  departmentId?: string | null;
  departmentName?: string;
  startDate: string;
  endDate: string;
  totalDays?: number;
  type: 'Vacation' | 'Sick' | 'Casual' | 'Earned' | 'Holiday' | 'Emergency' | 'Unpaid' | string;
  reason?: string;
  status: LeaveStatus;
  remarks?: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  approvedDate?: string | null;
  rejectedBy?: string | null;
  rejectedByName?: string | null;
  rejectedDate?: string | null;
  cancelledBy?: string | null;
  cancelledByName?: string | null;
  cancelledDate?: string | null;
  createdDate?: string | null;
  modifiedDate?: string | null;
  canApprove?: boolean;
  canReject?: boolean;
  canCancel?: boolean;
}

export interface LeaveSummary {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  cancelled: number;
}

export interface LeaveListParams {
  scope?: 'all' | 'team' | 'mine';
  status?: string;
  leaveType?: string;
  departmentId?: string;
  userId?: string;
  search?: string;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

export interface LeaveListResponse {
  success: boolean;
  items: Leave[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: LeaveSummary;
  scope: {
    userId: string;
    roleName: string;
    departmentId: string | null;
    departmentName: string | null;
    canApprove: boolean;
    canViewAllDepartments: boolean;
  };
}

export interface LeaveFilterOptionsResponse {
  success: boolean;
  departments: Array<{ id: string; name: string }>;
  employees: Array<{
    id: string;
    fullName: string;
    employeeCode: string;
    departmentId: string | null;
    departmentName: string;
    roleName: string;
  }>;
  leaveTypes: string[];
  statuses: LeaveStatus[];
  scope: {
    userId: string;
    roleName: string;
    departmentId: string | null;
    departmentName: string | null;
    canApprove: boolean;
    canViewAllDepartments: boolean;
  };
}

export interface Notification {
  id: string;
  userId: string;
  message: string;
  type: 'TaskAssignment' | 'ReviewRetake' | 'DeadlineWarning';
  isRead: boolean;
  createdAt: string;
}

export interface ShotStatusHistory {
  id: string;
  shotId: string;
  statusFrom: string;
  statusTo: string;
  changedById: string;
  changedAt: string;
}
