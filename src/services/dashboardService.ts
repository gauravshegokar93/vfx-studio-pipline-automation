import { apiClient } from '@/services/apiClient';

export interface DashboardFilterParams {
  projectId?: string;
  departmentId?: string;
  stageId?: string;
  dateRange?: string;
  startDate?: string;
  endDate?: string;
}

export interface DashboardQualitySummary {
  internalApprovedShots: number;
  internalKbs: number;
  internalApprovalRate: number | null;
  clientSentShots: number | null;
  clientReviewPending: number | null;
  clientApprovedShots: number | null;
  clientKbs: number;
  schemaSupport?: {
    internalApprovedShots: boolean;
    internalKbs: boolean;
    clientSentShots: boolean;
    clientReviewPending: boolean;
    clientApprovedShots: boolean;
    clientKbs: boolean;
    clientWorkflowNote?: string;
  };
}

export interface DashboardDepartmentPerformance {
  stageId: number;
  department: string;
  totalCompletedShots: number;
  totalTasks: number;
  completedTasks: number;
  internalApprovedShots: number;
  artistApprovedContributions: number;
  sharedApprovedShots: number;
  sharedExtraContributions: number;
  unattributedApprovedShots?: number;
  internalKbs: number;
  clientApprovedShots: number | null;
  clientKbs: number;
  totalKbs: number;
  approvalRate: number | null;
  kickbackRate: number;
  highKickback: boolean;
  assignedBid: number;
  utilizedBid: number;
}

export interface DashboardArtistPerformance {
  artistId: number;
  artistName: string;
  employeeCode: string;
  isActive: boolean;
  stageId: number;
  department: string;
  totalCompletedShots: number;
  totalTasks: number;
  internalApprovedShots: number;
  sharedApprovedShots: number;
  internalKbs: number;
  clientApprovedShots: number | null;
  clientKbs: number;
  totalKbs: number;
  approvalRate: number | null;
  kickbackRate: number;
  highKickback: boolean;
  assignedBid: number;
  utilizedBid: number;
}

export interface DashboardPerformanceReconciliation {
  uniqueDeptApprovedShots: number;
  artistApprovedContributions: number;
  sharedApprovedShots: number;
  extraSharedContributions: number;
  inactiveArtistCount: number;
  inactiveArtistApprovedContributions: number;
}

export interface DashboardArtistShotItem {
  taskId: number;
  taskCode: string;
  shotId: number | null;
  shotCode: string;
  projectId: number | null;
  projectCode: string;
  projectName: string;
  stageId: number | null;
  stageName: string;
  statusName: string;
  isCompleted: boolean;
  internalApproved: boolean;
  sharedArtistCount?: number;
  targetBid: number;
  utilizedBid: number;
  internalKbs: number;
  clientKbs: number;
}

export interface DashboardArtistShotsResponse {
  success: boolean;
  artist: {
    artistId: number;
    artistName: string;
    employeeCode: string;
    isActive?: boolean;
    departmentName: string;
  };
  shots: DashboardArtistShotItem[];
}

export interface DashboardResponse {
  success: boolean;
  filter: {
    projectId: string;
    departmentId?: string;
    stageId?: string;
    dateRange: string;
    startDate: string | null;
    endDate: string | null;
    appliedDateRangeText: string;
    timezone?: string;
  };
  projectsList: {
    id: string;
    projectCode: string;
    projectName: string;
  }[];
  departmentsList?: {
    stageId: number;
    stageName: string;
    stageOrder: number;
  }[];
  kpi: {
    activeProjects: number;
    totalReels?: number;
    totalShots: number;
    completedShots?: number;
    shotCompletionRate?: number;
    activeTasks: number;
    overallCompletion: number;
    totalEstimatedBid?: number;
    totalCompletedBid?: number;
    totalTargetBid?: number;
    totalActualBid?: number;
    totalRemainingBid?: number;
    pendingReviews?: number;
  };
  projectProduction: {
    id: string;
    projectCode: string;
    projectName: string;
    status?: string | null;
    reels?: number;
    shots: number;
    tasks: number;
    unassigned?: number;
    assigned?: number;
    inProgress?: number;
    completed: number;
    wip: number;
    pendingReview: number;
    rework?: number;
    completionRate: number;
    estimatedHours: number;
    estimatedBid?: number;
    targetBid?: number;
    actualBid?: number;
    remainingBid?: number;
    breakHours?: number;
    idleHours?: number;
  }[];
  departmentStatus: {
    stageId?: number;
    department: string;
    totalTasks: number;
    unassigned?: number;
    assigned?: number;
    inProgress?: number;
    completed: number;
    wip: number;
    pendingReview: number;
    rework?: number;
    completionRate: number;
    estimatedBid?: number;
    completedBid?: number;
    targetBid?: number;
    actualBid?: number;
    remainingBid?: number;
    breakHours?: number;
    idleHours?: number;
  }[];
  qualitySummary?: DashboardQualitySummary;
  performance?: {
    departments: DashboardDepartmentPerformance[];
    artists: DashboardArtistPerformance[];
    reconciliation?: DashboardPerformanceReconciliation;
  };
  attentionRequired: {
    unassignedTasks: number;
    pendingReviews: number;
    overdueTasks: number;
    blockedTasks: number;
  };
  bidVsActual: {
    totalBidHours: number;
    totalActualHours: number;
    totalEstimatedBid?: number;
    totalTargetBid?: number;
    totalActualBid?: number;
    totalRemainingBid?: number;
    hasReliableLogs: boolean;
  };
  breakIdleSummary?: {
    totalBreakHours: number;
    totalIdleHours: number;
    attributedBreakHours: number;
    attributedIdleHours: number;
    unassociatedBreakHours: number;
    unassociatedIdleHours: number;
  };
  artistBreakIdleBreakdown?: {
    artistId: number;
    artistName: string;
    employeeCode: string;
    departmentName: string;
    projectId: number | null;
    projectCode: string;
    projectName: string;
    breakHours: number;
    idleHours: number;
  }[];
}

export const dashboardService = {
  getExecutiveDashboard: async (params?: DashboardFilterParams): Promise<DashboardResponse> => {
    const response = await apiClient.get<DashboardResponse>('/reports/dashboard', {
      params
    });
    return response.data;
  },
  getArtistShotDrilldown: async (
    artistId: number,
    params?: DashboardFilterParams
  ): Promise<DashboardArtistShotsResponse> => {
    const response = await apiClient.get<DashboardArtistShotsResponse>(
      `/reports/dashboard/artist-shots/${artistId}`,
      { params }
    );
    return response.data;
  }
};
