export type ResourceReportType =
  | 'resource-utilization'
  | 'artist-efficiency'
  | 'shot-utilization'
  | 'date-utilization'
  | 'show-utilization'
  | 'batch-utilization';

export type ExportFormat = 'xlsx' | 'csv' | 'pdf';

export type AvailabilityMode = 'mtd' | 'full_month';
export type DateRangePreset = 'all' | 'today' | 'this_week' | 'this_month' | 'last_month' | 'month' | 'custom';
export type DatePeriodType = 'daily' | 'weekly' | 'monthly';
export type ReportScopeLevel = 'studio' | 'department' | 'self';
export type RolePopulation = 'artists_only' | 'artists_and_leads';

export interface ResourceReportFilterState {
  dateRange: DateRangePreset;
  month: string; // 'all' | '1'..'12'
  year: string;  // 'all' | '2025'..
  startDate: string;
  endDate: string;
  availabilityMode: AvailabilityMode;
  asOfDate: string;
  includeLeads: boolean;
  periodType: DatePeriodType;
  departmentId: string; // 'all' | id (stageId filter derives automatically or uses departmentId/stageId)
  stageId: string;
  projectId: string;
  sequenceId: string;
  shotCode: string;
  artistId: string;
  leadId: string;
  importBatchId: string;
  statusId: string; // 'all' | '1'..'5' | 'unassigned'
  search: string;
}

export interface ProjectOption {
  id: number;
  projectCode: string;
  projectName: string;
}

export interface SequenceOption {
  id: number;
  sequenceCode: string;
  projectId: number | null;
}

export interface DepartmentOption {
  id: number;
  departmentName: string;
  stageId: number | null;
}

export interface ArtistOption {
  id: number;
  fullName: string;
  employeeCode: string;
  departmentName: string | null;
}

export interface LeadOption {
  id: number;
  fullName: string;
  departmentName: string | null;
}

export interface BatchOption {
  importBatchId: number;
  batchName: string;
  batchNo: string;
  projectId: number | null;
  batchCode: string;
}

export interface StatusOption {
  id: number;
  name: string;
}

export interface ResourceReportFilterOptions {
  projects: ProjectOption[];
  sequences: SequenceOption[];
  departments: DepartmentOption[];
  artists: ArtistOption[];
  leads: LeadOption[];
  batches: BatchOption[];
  statuses: StatusOption[];
}

export interface FilterOptionsApiResponse {
  success: boolean;
  scope: ReportScopeLevel;
  authorizedDepartmentId: number | null;
  authorizedStageId: number | null;
  options: ResourceReportFilterOptions;
}

export interface ReportWindowMeta {
  periodStart: string;
  periodEnd: string;
  availStart: string;
  availEnd: string;
  availabilityMode: AvailabilityMode;
  asOfDate: string;
  isTruncatedToMtd: boolean;
  includesFutureDays: boolean;
  isExplicitRange: boolean;
  month?: number | null;
  year?: number | null;
  previousMonth?: {
    month: number;
    year: number;
    startDate: string;
    endDate: string;
  } | null;
}

export interface TrainingStatusMeta {
  tracked: boolean;
  status: string;
  hours: number | null;
  bids: number | null;
  note: string;
}

export interface ReportPagination {
  page: number;
  pageSize: number;
  totalRecords: number;
  totalPages: number;
}

// 1. Overall Resource Utilization
export interface ResourceUtilizationItem {
  stageId: number | null;
  departmentId: number | null;
  departmentName: string;
  projectId: number;
  projectCode: string;
  projectName: string;
  totalDailyAvailabilityBid: number;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  bidUtilizationPct: number | null;
  capacityUtilizationPct: number | null;
  isOverUtilized: boolean;
  overUtilizationIndicator: 'OVER_UTILIZED' | 'WITHIN_BID';
  assignedTaskCount: number;
  assignedArtistCount: number;
  activeWorkedArtists: number;
}

export interface ResourceUtilizationDeptGroup {
  stageId: number | null;
  departmentId: number | null;
  departmentName: string;
  totalDailyAvailabilityBid: number;
  eligibleArtistsCount: number;
  approvedLeaveDays: number;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  bidUtilizationPct: number | null;
  capacityUtilizationPct: number | null;
  unusedCapacityBid: number;
  isOverUtilized: boolean;
  projects: ResourceUtilizationItem[];
}

export interface ResourceUtilizationResponse {
  success: boolean;
  reportType: 'resource-utilization';
  scope: ReportScopeLevel;
  rolePopulation: RolePopulation;
  window: ReportWindowMeta;
  pagination: ReportPagination;
  grandTotal: {
    totalDailyAvailabilityBid: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    bidUtilizationPct: number | null;
    capacityUtilizationPct: number | null;
    unusedCapacityBid: number;
    isOverUtilized: boolean;
    overUtilizedProjectRows: number;
    nonProductive: {
      approvedLeaveDays: number;
      breakHours: number;
      idleHours: number;
      training: TrainingStatusMeta;
    };
  };
  departmentSubtotals: ResourceUtilizationDeptGroup[];
  items: ResourceUtilizationItem[];
}

// 2. Artist Monthly Efficiency
export interface ArtistEfficiencyItem {
  artistId: number;
  artistName: string;
  employeeCode: string;
  roleName: string;
  departmentId: number | null;
  departmentName: string;
  leadName: string;
  workingDays: number;
  approvedLeaveDays: number;
  totalDailyAvailabilityBid: number;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  earnedTargetBid: number;
  completedWorkUtilizedBid: number;
  assignedTasksCount: number;
  completedTasksCount: number;
  capacityUtilizationPct: number | null;
  efficiencyPct: number | null;
  unusedCapacityBid: number;
  isOverUtilized: boolean;
  hasUnusedCapacity: boolean;
  breakHours: number;
  idleHours: number;
  previousMonth: {
    month: number;
    year: number;
    utilizedBid: number;
    earnedTargetBid: number;
    completedWorkUtilizedBid: number;
    capacityUtilizationPct: number | null;
    efficiencyPct: number | null;
  } | null;
}

export interface ArtistEfficiencyDeptSummary {
  departmentId: number | null;
  departmentName: string;
  artistCount: number;
  workingDays: number;
  approvedLeaveDays: number;
  totalDailyAvailabilityBid: number;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  earnedTargetBid: number;
  completedWorkUtilizedBid: number;
  capacityUtilizationPct: number | null;
  efficiencyPct: number | null;
  overUtilizedArtistsCount: number;
  unusedCapacityArtistsCount: number;
}

export interface ArtistEfficiencyResponse {
  success: boolean;
  reportType: 'artist-efficiency';
  scope: ReportScopeLevel;
  rolePopulation: RolePopulation;
  window: ReportWindowMeta;
  training: TrainingStatusMeta;
  pagination: ReportPagination;
  grandTotal: {
    artistCount: number;
    workingDays: number;
    approvedLeaveDays: number;
    totalDailyAvailabilityBid: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    earnedTargetBid: number;
    completedWorkUtilizedBid: number;
    capacityUtilizationPct: number | null;
    efficiencyPct: number | null;
    overUtilizedArtistsCount: number;
    unusedCapacityArtistsCount: number;
    breakHours: number;
    idleHours: number;
  };
  departmentSummaries: ArtistEfficiencyDeptSummary[];
  items: ArtistEfficiencyItem[];
}

// 3. Shot-wise Utilization
export interface ShotTaskBreakdownItem {
  taskId: number;
  taskCode: string;
  taskName: string;
  stageId: number | null;
  departmentName: string;
  assignedArtist: string;
  showBid: number;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  utilizationPct: number | null;
  isOverUtilized: boolean;
  statusId: number | null;
  taskStatus: string;
}

export interface ShotUtilizationItem {
  shotId: number;
  shotCode: string;
  sequenceId: number;
  sequenceCode: string;
  projectId: number;
  projectCode: string;
  projectName: string;
  department: string;
  assignedArtist: string;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  showBids: number;
  utilizationPct: number | null;
  isOverUtilized: boolean;
  taskStatus: string;
  taskCount: number;
  tasks: ShotTaskBreakdownItem[];
}

export interface ShotUtilizationResponse {
  success: boolean;
  reportType: 'shot-utilization';
  scope: ReportScopeLevel;
  pagination: ReportPagination;
  grandTotal: {
    totalShots: number;
    totalTasks: number;
    showBids: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    utilizationPct: number | null;
    overUtilizedShotsCount: number;
  };
  items: ShotUtilizationItem[];
}

// 4. Date-wise Utilization
export interface DateProjectColumn {
  projectId: number;
  projectCode: string;
  projectName: string;
  utilizedBid: number;
  assignedBid?: number;
}

export interface DatePivotRow {
  stageId: number | null;
  departmentName: string;
  dailyAvailabilityBid: number;
  approvedLeaveBid: number;
  breakBid: number;
  idleBid: number;
  breakHours: number;
  idleHours: number;
  training: TrainingStatusMeta;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  capacityUtilizationPct: number | null;
  projectCells: Record<string, {
    projectId: number;
    projectCode: string;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    isOverUtilized: boolean;
  }>;
  drillDown: Array<{
    projectId: number;
    projectCode: string;
    projectName: string;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    artists: Array<{
      artistId: number;
      artistName: string;
      assignedBid: number;
      utilizedBid: number;
      remainingBid: number;
    }>;
  }>;
}

export interface DatePeriodItem {
  periodKey: string;
  periodType: DatePeriodType;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  breakHours: number;
  idleHours: number;
  departments: Array<{
    departmentName: string;
    stageId: number | null;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    projects: Array<{
      projectId: number;
      projectCode: string;
      assignedBid: number;
      utilizedBid: number;
      remainingBid: number;
    }>;
  }>;
}

export interface DateUtilizationResponse {
  success: boolean;
  reportType: 'date-utilization';
  scope: ReportScopeLevel;
  rolePopulation: RolePopulation;
  periodType: DatePeriodType;
  window: ReportWindowMeta;
  pagination: ReportPagination;
  projectColumns: DateProjectColumn[];
  grandTotal: {
    dailyAvailabilityBid: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    capacityUtilizationPct: number | null;
    approvedLeaveBid: number;
    breakHours: number;
    idleHours: number;
    training: TrainingStatusMeta;
  };
  departmentPivot: DatePivotRow[];
  items: DatePeriodItem[];
}

// 5. Show-wise Utilization
export interface ShowUtilizationItem {
  projectId: number;
  projectCode: string;
  projectName: string;
  projectStatus: string;
  totalArtistsAssigned: number;
  totalDailyAvailabilityBid: number;
  totalShowBids: number;
  totalAssignedBid: number;
  totalUtilizedBid: number;
  totalRemainingBid: number;
  bidUtilizationPct: number | null;
  capacityUtilizationPct: number | null;
  isOverUtilized: boolean;
  totalShotsCount: number;
  overUtilizedShotsCount: number;
  underUtilizedShotsCount: number;
  totalTasksCount: number;
  completedTasksCount: number;
  wipTasksCount: number;
  unassignedTasksCount: number;
  completionPct: number | null;
  breakHours: number;
  idleHours: number;
  training: TrainingStatusMeta;
  departmentUtilization: Array<{
    departmentName: string;
    stageId: number | null;
    showBids: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    completedTasksCount: number;
    wipTasksCount: number;
  }>;
  artistUtilization: Array<{
    artistId: number;
    artistName: string;
    employeeCode: string;
    stageId: number | null;
    departmentName: string;
    dailyAvailabilityBid: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    assignedTasksCount: number;
    isOverUtilized: boolean;
  }>;
  sequenceUtilization: Array<{
    sequenceId: number;
    sequenceCode: string;
    totalShots: number;
    showBids: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
  }>;
  shotUtilization: Array<{
    shotId: number;
    shotCode: string;
    sequenceId: number;
    sequenceCode: string;
    showBids: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    tasks: Array<{
      taskId: number;
      taskCode: string;
      taskName: string;
      departmentName: string;
      estimatedBid: number;
      assignedBid: number;
      utilizedBid: number;
      remainingBid: number;
      statusId: number | null;
      taskStatus: string;
    }>;
  }>;
}

export interface ShowUtilizationResponse {
  success: boolean;
  reportType: 'show-utilization';
  scope: ReportScopeLevel;
  rolePopulation: RolePopulation;
  window: ReportWindowMeta;
  pagination: ReportPagination;
  grandTotal: {
    totalShows: number;
    totalShowBids: number;
    totalAssignedBid: number;
    totalUtilizedBid: number;
    totalRemainingBid: number;
    bidUtilizationPct: number | null;
    overUtilizedShotsCount: number;
    completedTasksCount: number;
    wipTasksCount: number;
  };
  items: ShowUtilizationItem[];
}

// 6. Batch-wise Utilization
export interface BatchUtilizationItem {
  importBatchId: number;
  batchNo: string;
  batchName: string;
  batchCode: string | null;
  projectId: number;
  projectCode: string;
  projectName: string;
  department: string;
  artist: string;
  totalShots: number;
  totalTasks: number;
  completedTasks: number;
  estimatedBid: number;
  assignedBid: number;
  utilizedBid: number;
  remainingBid: number;
  utilizationPct: number | null;
  completionPct: number | null;
  completionStatus: string;
  isOverUtilized: boolean;
  createdDate: string | null;
}

export interface BatchUtilizationResponse {
  success: boolean;
  reportType: 'batch-utilization';
  scope: ReportScopeLevel;
  batchSourceNote: string;
  pagination: ReportPagination;
  grandTotal: {
    totalBatches: number;
    totalShots: number;
    totalTasks: number;
    completedTasks: number;
    estimatedBid: number;
    assignedBid: number;
    utilizedBid: number;
    remainingBid: number;
    utilizationPct: number | null;
  };
  items: BatchUtilizationItem[];
}

export type AnyResourceReportResponse =
  | ResourceUtilizationResponse
  | ArtistEfficiencyResponse
  | ShotUtilizationResponse
  | DateUtilizationResponse
  | ShowUtilizationResponse
  | BatchUtilizationResponse;
