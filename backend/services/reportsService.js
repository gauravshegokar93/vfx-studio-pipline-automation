const { sql, config } = require('../config/db');
const { hasWorkStatusTable } = require('./workStatusService');
const { getClientWorkflowSummary } = require('./clientWorkflowService');
const { effectiveTaskStatusIdSql, TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL } = require('../utils/taskStatusHelper');
const { buildComplexitySelectSql } = require('../utils/complexityHelper');

const TASK_COMPLEXITY_TB_SQL = buildComplexitySelectSql({
  projectIdExpr: 'tb.ProjectId',
  projectCodeExpr: 'tb.ProjectCode',
  projectNameExpr: 'tb.ProjectName',
  shotCodeExpr: 'tb.ShotCode',
  sequenceCodeExpr: 'tb.SequenceCode',
  reelNameExpr: 'tb.ReelName'
});
const TASK_COMPLEXITY_SM_SQL = buildComplexitySelectSql({
  projectIdExpr: 'pm.ProjectId',
  projectCodeExpr: 'pm.ProjectCode',
  projectNameExpr: 'pm.ProjectName',
  shotCodeExpr: 'sm.ShotCode',
  sequenceCodeExpr: 'seq.SequenceCode',
  reelNameExpr: 'r.ReelName'
});
const TASK_COMPLEXITY_S_SQL = buildComplexitySelectSql();

const EFF_TASK_STATUS_TA = effectiveTaskStatusIdSql('t', 'ta');
const EFF_TASK_STATUS_AGG = effectiveTaskStatusIdSql('t', 'ta_agg');
const EFF_TASK_STATUS_STAT = effectiveTaskStatusIdSql('t', 'ta_status');

const INTERNAL_KB_SQL = (alias = '') => {
  const p = alias ? `${alias}.` : '';
  return `(${p}KBSource IN ('LEAD', 'SUPERVISOR') OR (${p}KBSource IS NULL AND (${p}ReviewID IS NOT NULL OR ISNULL(${p}Reason, '') <> 'Client Revision')))`;
};

const CLIENT_KB_SQL = (alias = '') => {
  const p = alias ? `${alias}.` : '';
  return `(${p}KBSource = 'CLIENT' OR (${p}KBSource IS NULL AND ${p}ReviewID IS NULL AND ${p}Reason = 'Client Revision'))`;
};

const TRACKED_PRODUCTION_ROLE_WHERE = "((r.RoleName IN ('Artist', 'Team Lead', 'Lead') OR u.RoleId IN (4, 5)) AND ISNULL(r.RoleName, '') <> 'Super Admin' AND ISNULL(u.RoleId, 0) <> 1)";

const WS_DURATION_SEC_SQL = (alias = 'ws') => `
  CASE
    WHEN ${alias}.EndTime IS NOT NULL THEN ISNULL(${alias}.DurationSeconds, CASE WHEN DATEDIFF(SECOND, ${alias}.StartTime, ${alias}.EndTime) > 0 THEN DATEDIFF(SECOND, ${alias}.StartTime, ${alias}.EndTime) ELSE 0 END)
    ELSE CASE WHEN DATEDIFF(SECOND, ${alias}.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, ${alias}.StartTime, GETDATE()) ELSE 0 END
  END
`;

const IST_OFFSET_MS = 330 * 60 * 1000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatYmdFromUtcDate(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function resolveIstDashboardDateRange({ dateRange, startDate, endDate } = {}) {
  if (!dateRange || dateRange === 'all') {
    return {
      hasDateFilter: false,
      startDateStr: null,
      endDateStr: null,
      startDT: null,
      endDT: null,
      appliedDateRangeText: 'All Dates'
    };
  }

  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const dayOfMonth = nowIst.getUTCDate();
  const dayOfWeek = nowIst.getUTCDay(); // 0=Sun..6=Sat

  let startYmd = null;
  let endYmd = null;

  if (dateRange === 'today') {
    startYmd = formatYmdFromUtcDate(nowIst);
    endYmd = startYmd;
  } else if (dateRange === 'this_week') {
    const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const mondayIst = new Date(Date.UTC(y, m, dayOfMonth + mondayOffset));
    const sundayIst = new Date(Date.UTC(y, m, dayOfMonth + mondayOffset + 6));
    startYmd = formatYmdFromUtcDate(mondayIst);
    endYmd = formatYmdFromUtcDate(sundayIst);
  } else if (dateRange === 'this_month') {
    const firstIst = new Date(Date.UTC(y, m, 1));
    const lastIst = new Date(Date.UTC(y, m + 1, 0));
    startYmd = formatYmdFromUtcDate(firstIst);
    endYmd = formatYmdFromUtcDate(lastIst);
  } else if (dateRange === 'custom' && startDate && endDate) {
    const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
    const sRaw = String(startDate).trim().slice(0, 10);
    const eRaw = String(endDate).trim().slice(0, 10);
    if (ymdRe.test(sRaw) && ymdRe.test(eRaw)) {
      if (sRaw <= eRaw) {
        startYmd = sRaw;
        endYmd = eRaw;
      } else {
        startYmd = eRaw;
        endYmd = sRaw;
      }
    }
  }

  if (!startYmd || !endYmd) {
    return {
      hasDateFilter: false,
      startDateStr: null,
      endDateStr: null,
      startDT: null,
      endDT: null,
      appliedDateRangeText: 'All Dates'
    };
  }

  return {
    hasDateFilter: true,
    startDateStr: startYmd,
    endDateStr: endYmd,
    startDT: `${startYmd} 00:00:00.000`,
    endDT: `${endYmd} 23:59:59.997`,
    appliedDateRangeText: `${startYmd} to ${endYmd}`
  };
}

/**
 * Executive Dashboard Overview (Production Head / Director View)
 */
async function getDashboardData({ projectId, departmentId, stageId, dateRange, startDate, endDate } = {}) {
  const pool = await sql.connect(config);

  // 1. Lookup lists for filters
  const [projectsListRes, stagesListRes] = await Promise.all([
    pool.request().query(`
      SELECT ProjectId AS id, ProjectCode AS projectCode, ProjectName AS projectName
      FROM ProjectMaster
      ORDER BY ProjectName ASC
    `),
    pool.request().query(`
      SELECT StageId AS stageId, StageName AS stageName, ISNULL(StageOrder, StageId) AS stageOrder
      FROM WorkflowStageMaster
      ORDER BY ISNULL(StageOrder, StageId) ASC, StageId ASC
    `)
  ]);
  const projectsList = projectsListRes.recordset || [];
  const departmentsList = (stagesListRes.recordset || []).map((s) => ({
    stageId: Number(s.stageId),
    stageName: s.stageName,
    stageOrder: Number(s.stageOrder)
  }));

  // Resolve Project filter
  let resolvedProjectId = null;
  let hasProjectFilter = false;
  if (projectId !== undefined && projectId !== null && projectId !== '' && String(projectId).toLowerCase() !== 'all') {
    const parsedProj = parseInt(projectId, 10);
    if (!isNaN(parsedProj) && parsedProj > 0) {
      resolvedProjectId = parsedProj;
      hasProjectFilter = true;
    }
  }

  // Resolve Department / Stage filter (accepts WorkflowStageMaster.StageId or DepartmentMaster.DepartmentId)
  let resolvedStageId = null;
  let hasStageFilter = false;
  const rawDeptInput = (stageId !== undefined && stageId !== null && stageId !== '' && String(stageId).toLowerCase() !== 'all')
    ? stageId
    : departmentId;

  if (rawDeptInput !== undefined && rawDeptInput !== null && rawDeptInput !== '' && String(rawDeptInput).toLowerCase() !== 'all') {
    const parsedDept = parseInt(rawDeptInput, 10);
    if (!isNaN(parsedDept) && parsedDept > 0) {
      const directStage = departmentsList.find((s) => s.stageId === parsedDept);
      if (directStage) {
        resolvedStageId = directStage.stageId;
        hasStageFilter = true;
      } else {
        const deptRes = await pool.request()
          .input('DepartmentId', sql.BigInt, parsedDept)
          .query(`
            SELECT TOP 1 w.StageId
            FROM DepartmentMaster d
            INNER JOIN WorkflowStageMaster w ON (
              LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
              OR (LOWER(LTRIM(RTRIM(d.DepartmentName))) = 'compositing' AND LOWER(LTRIM(RTRIM(w.StageName))) = 'comp')
            )
            WHERE d.DepartmentId = @DepartmentId
          `);
        if (deptRes.recordset?.[0]?.StageId) {
          resolvedStageId = Number(deptRes.recordset[0].StageId);
          hasStageFilter = true;
        }
      }
    }
  }

  // Resolve IST Date Window
  const dateWindow = resolveIstDashboardDateRange({ dateRange, startDate, endDate });
  const { hasDateFilter, startDateStr, endDateStr, startDT, endDT, appliedDateRangeText } = dateWindow;

  const createBoundReq = () => {
    const r = pool.request();
    if (hasProjectFilter) r.input('ProjectId', sql.BigInt, resolvedProjectId);
    if (hasStageFilter) r.input('StageId', sql.BigInt, resolvedStageId);
    if (hasDateFilter) {
      r.input('StartDTStr', sql.VarChar(30), startDT);
      r.input('EndDTStr', sql.VarChar(30), endDT);
      r.input('StartWorkDate', sql.Date, startDateStr);
      r.input('EndWorkDate', sql.Date, endDateStr);
    }
    return r;
  };

  // Shared WHERE conditions
  const pWhere = [];
  const tWhere = ['(t.IsActive = 1 OR t.IsActive IS NULL)', '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)', "ISNULL(t.WorkflowStatus, '') <> 'OMIT'"];
  const timeLogWhere = [];

  if (hasProjectFilter) {
    pWhere.push('p.ProjectId = @ProjectId');
    tWhere.push('pm.ProjectId = @ProjectId');
    timeLogWhere.push('pm.ProjectId = @ProjectId');
  }

  if (hasStageFilter) {
    tWhere.push('t.WorkflowStageID = @StageId');
    timeLogWhere.push('t.WorkflowStageID = @StageId');
  }

  if (hasDateFilter) {
    tWhere.push('t.CreatedDate >= CAST(@StartDTStr AS DATETIME2) AND t.CreatedDate <= CAST(@EndDTStr AS DATETIME2)');
    timeLogWhere.push('tl.WorkDate >= @StartWorkDate AND tl.WorkDate <= @EndWorkDate');
  }

  const pWhereSql = pWhere.length ? `WHERE ${pWhere.join(' AND ')}` : '';
  const tWhereSql = tWhere.length ? `WHERE ${tWhere.join(' AND ')}` : '';
  const timeLogWhereSql = timeLogWhere.length ? `WHERE ${timeLogWhere.join(' AND ')}` : '';
  const dateTaskCond = hasDateFilter ? 'AND t.CreatedDate >= CAST(@StartDTStr AS DATETIME2) AND t.CreatedDate <= CAST(@EndDTStr AS DATETIME2)' : '';
  const dateWorkCond = hasDateFilter ? 'AND WorkDate >= @StartWorkDate AND WorkDate <= @EndWorkDate' : '';
  const stageTaskCond = hasStageFilter ? 'AND t.WorkflowStageID = @StageId' : '';

  // Run core executive dashboard queries in parallel using isolated requests
  const [
    kpiProjectsShots,
    kpiTasks,
    timeLogRes,
    overdueRes,
    projectProduction,
    deptBreakdown,
    qualitySummaryRes,
    deptPerfRes,
    artistPerfRes,
    clientWfSummary
  ] = await Promise.all([
    // 2. KPI: Active Projects & Pipeline Shots (unfiltered stage)
    createBoundReq().query(`
      SELECT
        COUNT(DISTINCT p.ProjectId) AS totalProjects,
        COUNT(DISTINCT sm.ShotId) AS totalShots,
        COUNT(DISTINCT r.ReelId) AS totalReels
      FROM ProjectMaster p
      LEFT JOIN ReelMaster r ON r.ProjectId = p.ProjectId
      LEFT JOIN SequenceMaster seq ON seq.ReelId = r.ReelId
      LEFT JOIN ShotMaster sm ON sm.SequenceId = seq.SequenceId
      ${pWhereSql}
    `),

    // 3. KPI: Task counts, Shot Completion (no double-count), and Bid Metrics (once per TaskID)
    createBoundReq().query(`
      ;WITH TaskRollup AS (
        SELECT
          t.TaskID,
          t.ShotID,
          pm.ProjectId,
          ISNULL(t.EstimatedHours, 0) AS EstimatedHours,
          ISNULL(ta.TargetHours, 0) AS TargetHours,
          ta.AssignmentCount,
          (${EFF_TASK_STATUS_TA}) AS EffectiveStatusID
        FROM TaskMaster t
        LEFT JOIN (
          SELECT TaskID, SUM(TargetHours) AS TargetHours, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
          FROM TaskAssignment
          GROUP BY TaskID
        ) ta ON t.TaskID = ta.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        ${tWhereSql}
      ),
      ShotTaskAgg AS (
        SELECT
          ShotID,
          COUNT(*) AS TaskCnt,
          SUM(CASE WHEN EffectiveStatusID = 4 THEN 1 ELSE 0 END) AS CompCnt
        FROM TaskRollup
        WHERE ShotID IS NOT NULL
        GROUP BY ShotID
      )
      SELECT
        (SELECT COUNT(*) FROM TaskRollup) AS totalTasks,
        (SELECT COUNT(DISTINCT ProjectId) FROM TaskRollup WHERE ProjectId IS NOT NULL) AS activeProjectCount,
        (SELECT SUM(CASE WHEN AssignmentCount IS NULL OR AssignmentCount = 0 THEN 1 ELSE 0 END) FROM TaskRollup) AS unassignedTasks,
        (SELECT SUM(CASE WHEN EffectiveStatusID = 1 THEN 1 ELSE 0 END) FROM TaskRollup) AS assignedTasks,
        (SELECT SUM(CASE WHEN EffectiveStatusID = 2 THEN 1 ELSE 0 END) FROM TaskRollup) AS inProgressTasks,
        (SELECT SUM(CASE WHEN EffectiveStatusID = 3 THEN 1 ELSE 0 END) FROM TaskRollup) AS reviewTasks,
        (SELECT SUM(CASE WHEN EffectiveStatusID = 4 THEN 1 ELSE 0 END) FROM TaskRollup) AS completedTasks,
        (SELECT SUM(CASE WHEN EffectiveStatusID = 5 THEN 1 ELSE 0 END) FROM TaskRollup) AS reworkTasks,
        (SELECT COALESCE(SUM(EstimatedHours), 0) FROM TaskRollup) AS totalEstimatedHours,
        (SELECT COALESCE(SUM(CASE WHEN EffectiveStatusID = 4 THEN EstimatedHours ELSE 0 END), 0) FROM TaskRollup) AS completedEstimatedHours,
        (SELECT COALESCE(SUM(TargetHours), 0) FROM TaskRollup) AS totalTargetHours,
        (SELECT COUNT(*) FROM ShotTaskAgg) AS totalTaskShots,
        (SELECT COUNT(*) FROM ShotTaskAgg WHERE TaskCnt > 0 AND CompCnt = TaskCnt) AS completedShots
    `),

    // 4. TimeLog / Actual Hours
    createBoundReq().query(`
      SELECT COALESCE(SUM(
        CASE
          WHEN tl.EndTime IS NOT NULL THEN tl.HoursWorked
          ELSE DATEDIFF(SECOND, tl.StartTime, GETDATE()) / 3600.0
        END
      ), 0) AS totalActualHours
      FROM TimeLog tl
      LEFT JOIN TaskMaster t ON tl.TaskID = t.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      ${timeLogWhereSql}
    `),

    // 5. Attention Required: Overdue count
    createBoundReq().query(`
      SELECT COUNT(t.TaskID) AS cnt
      FROM TaskMaster t
      LEFT JOIN (
        SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
        FROM TaskAssignment
        GROUP BY TaskID
      ) ta ON t.TaskID = ta.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        AND t.DueDate IS NOT NULL AND t.DueDate < GETDATE() AND ((${EFF_TASK_STATUS_TA}) IS NULL OR (${EFF_TASK_STATUS_TA}) != 4)
        ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
        ${stageTaskCond}
        ${dateTaskCond}
    `),

    // 6. Project Production Breakdown Matrix
    createBoundReq().query(`
      SELECT
        p.ProjectId AS id,
        p.ProjectCode AS projectCode,
        p.ProjectName AS projectName,
        st.StatusName AS status,
        COUNT(DISTINCT r.ReelId) AS totalReels,
        COUNT(DISTINCT CASE WHEN t.TaskID IS NOT NULL THEN sm.ShotId ELSE ${hasStageFilter || hasDateFilter ? 'NULL' : 'sm.ShotId'} END) AS totalShots,
        COUNT(t.TaskID) AS totalTasks,
        SUM(CASE WHEN t.TaskID IS NOT NULL AND (ta.AssignmentCount IS NULL OR ta.AssignmentCount = 0) AND ISNULL(t.StatusID, 1) != 4 THEN 1 ELSE 0 END) AS unassignedTasks,
        SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 1 THEN 1 ELSE 0 END) AS assignedTasks,
        SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 2 THEN 1 ELSE 0 END) AS inProgressTasks,
        SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 3 THEN 1 ELSE 0 END) AS reviewTasks,
        SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completedTasks,
        SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 5 THEN 1 ELSE 0 END) AS reworkTasks,
        COALESCE(SUM(t.EstimatedHours), 0) AS estimatedHours,
        COALESCE(SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 4 THEN t.EstimatedHours ELSE 0 END), 0) AS completedEstimatedHours,
        COALESCE(SUM(ta.TargetHours), 0) AS targetHours,
        COALESCE(SUM(tl.actualWorkedHours), 0) AS actualHours
      FROM ProjectMaster p
      LEFT JOIN StatusMaster st ON p.StatusId = st.StatusId
      LEFT JOIN ReelMaster r ON r.ProjectId = p.ProjectId
      LEFT JOIN SequenceMaster seq ON seq.ReelId = r.ReelId
      LEFT JOIN ShotMaster sm ON sm.SequenceId = seq.SequenceId
      LEFT JOIN TaskMaster t ON t.ShotID = sm.ShotId
        AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ${stageTaskCond}
        ${dateTaskCond}
      LEFT JOIN (
        SELECT TaskID, SUM(TargetHours) AS TargetHours, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
        FROM TaskAssignment
        GROUP BY TaskID
      ) ta ON t.TaskID = ta.TaskID
      LEFT JOIN (
        SELECT TaskID, SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS actualWorkedHours
        FROM TimeLog
        WHERE 1=1 ${dateWorkCond}
        GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      ${pWhereSql}
      GROUP BY p.ProjectId, p.ProjectCode, p.ProjectName, st.StatusName
      ORDER BY p.ProjectName ASC
    `),

    // 7. Department Status Breakdown (respects stage filter & date filter cleanly)
    createBoundReq().query(`
      SELECT
        w.StageId AS stageId,
        w.StageName AS stageName,
        COUNT(t.TaskID) AS totalTasks,
        SUM(CASE WHEN (ta.AssignmentCount IS NULL OR ta.AssignmentCount = 0) AND ISNULL(t.StatusID, 1) != 4 THEN 1 ELSE 0 END) AS unassignedTasks,
        SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 1 THEN 1 ELSE 0 END) AS assignedTasks,
        SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 2 THEN 1 ELSE 0 END) AS inProgressTasks,
        SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 3 THEN 1 ELSE 0 END) AS reviewTasks,
        SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completedTasks,
        SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 5 THEN 1 ELSE 0 END) AS reworkTasks,
        COALESCE(SUM(t.EstimatedHours), 0) AS estimatedHours,
        COALESCE(SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN t.EstimatedHours ELSE 0 END), 0) AS completedEstimatedHours,
        COALESCE(SUM(ta.TargetHours), 0) AS targetHours,
        COALESCE(SUM(tl.actualWorkedHours), 0) AS actualHours
      FROM TaskMaster t
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN (
        SELECT TaskID, SUM(TargetHours) AS TargetHours, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
        FROM TaskAssignment
        GROUP BY TaskID
      ) ta ON t.TaskID = ta.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN (
        SELECT TaskID, SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS actualWorkedHours
        FROM TimeLog
        WHERE 1=1 ${dateWorkCond}
        GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      ${tWhereSql}
      GROUP BY w.StageId, w.StageName
      ORDER BY w.StageId ASC
    `),

    // 8. Section C: Internal & Client Quality Summary (read directly from TaskReview & TaskRework)
    createBoundReq().query(`
      SELECT
        (
          SELECT COUNT(DISTINCT t.ShotID)
          FROM TaskReview tr
          INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
          LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
            AND tr.ReviewStatus = 'Approved'
            AND t.ShotID IS NOT NULL
            ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
            ${stageTaskCond}
            ${hasDateFilter ? 'AND tr.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        ) AS internalApprovedShots,
        (
          SELECT COUNT(DISTINCT rw.ReworkID)
          FROM TaskRework rw
          INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
          LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
            AND ISNULL(rw.IsDeleted, 0) = 0
            AND ${INTERNAL_KB_SQL('rw')}
            ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
            ${stageTaskCond}
            ${hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        ) AS internalKbs,
        (
          SELECT COUNT(DISTINCT t.ShotID)
          FROM TaskRework rw
          INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
          LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
            AND ISNULL(rw.IsDeleted, 0) = 0
            AND ${INTERNAL_KB_SQL('rw')}
            AND t.ShotID IS NOT NULL
            ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
            ${stageTaskCond}
            ${hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        ) AS uniqueKbShots,
        (
          SELECT COUNT(DISTINCT lk.ShotID)
          FROM (
            SELECT
              t.TaskID,
              t.ShotID,
              MAX(rw.RequestedDate) AS LatestKbDate,
              MAX(ISNULL(rw.ReviewID, 0)) AS MaxKbReviewID
            FROM TaskRework rw
            INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
            LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
            LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
            LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
            LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
            WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
              AND ISNULL(rw.IsDeleted, 0) = 0
              AND ${INTERNAL_KB_SQL('rw')}
              AND t.ShotID IS NOT NULL
              ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
              ${stageTaskCond}
              ${hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
            GROUP BY t.TaskID, t.ShotID
          ) lk
          OUTER APPLY (
            SELECT TOP 1 tr2.ReviewID, tr2.ReviewStatus, tr2.ReviewDate
            FROM TaskReview tr2
            WHERE tr2.TaskID = lk.TaskID
              ${hasDateFilter ? 'AND tr2.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr2.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
            ORDER BY tr2.ReviewDate DESC, tr2.ReviewID DESC
          ) latestRev
          WHERE NOT (
            latestRev.ReviewStatus = 'Approved'
            AND (
              latestRev.ReviewDate > lk.LatestKbDate
              OR (latestRev.ReviewDate = lk.LatestKbDate AND latestRev.ReviewID > lk.MaxKbReviewID)
            )
          )
        ) AS openKbShots,
        (
          SELECT COUNT(DISTINCT rw.ReworkID)
          FROM TaskRework rw
          INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
          LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
            AND ISNULL(rw.IsDeleted, 0) = 0
            AND ${CLIENT_KB_SQL('rw')}
            ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
            ${stageTaskCond}
            ${hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        ) AS clientKbs
    `),

    // 9. Section D (Department View): Independent DISTINCT shot & artist contribution counts per WorkflowStage
    createBoundReq().query(`
      ;WITH ShotStageAgg AS (
        SELECT
          t.WorkflowStageID AS StageId,
          t.ShotID,
          COUNT(*) AS TaskCnt,
          SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS CompCnt
        FROM TaskMaster t
        LEFT JOIN (
          SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
          FROM TaskAssignment
          GROUP BY TaskID
        ) ta ON t.TaskID = ta.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        ${tWhereSql}
        AND t.ShotID IS NOT NULL
        GROUP BY t.WorkflowStageID, t.ShotID
      ),
      StageCompleted AS (
        SELECT StageId, COUNT(*) AS totalCompletedShots
        FROM ShotStageAgg
        WHERE TaskCnt > 0 AND CompCnt = TaskCnt
        GROUP BY StageId
      ),
      ApprovedShotBase AS (
        SELECT DISTINCT t.WorkflowStageID AS StageId, t.ShotID
        FROM TaskReview tr
        INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          AND tr.ReviewStatus = 'Approved'
          AND t.ShotID IS NOT NULL
          ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
          ${stageTaskCond}
          ${hasDateFilter ? 'AND tr.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
      ),
      ApprovedShotArtistPairs AS (
        SELECT
          t.WorkflowStageID AS StageId,
          t.ShotID,
          COUNT(DISTINCT ta.UserID) AS ArtistCnt
        FROM TaskAssignment ta
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        INNER JOIN TaskReview tr ON tr.TaskID = t.TaskID AND tr.ReviewStatus = 'Approved'
        INNER JOIN UserMaster u ON ta.UserID = u.UserId
        LEFT JOIN RoleMaster rRole ON u.RoleId = rRole.RoleId
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster rl ON seq.ReelId = rl.ReelId
        LEFT JOIN ProjectMaster pm ON rl.ProjectId = pm.ProjectId
        WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          AND ta.StatusID = 4
          AND t.ShotID IS NOT NULL
          AND ((rRole.RoleName IN ('Artist', 'Team Lead', 'Lead') OR u.RoleId IN (4, 5)) AND ISNULL(rRole.RoleName, '') <> 'Super Admin' AND ISNULL(u.RoleId, 0) <> 1)
          ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
          ${stageTaskCond}
          ${hasDateFilter ? 'AND tr.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        GROUP BY t.WorkflowStageID, t.ShotID
      ),
      StageReviews AS (
        SELECT
          b.StageId,
          COUNT(DISTINCT b.ShotID) AS internalApprovedShots,
          ISNULL(SUM(ISNULL(p.ArtistCnt, 0)), 0) AS artistApprovedContributions,
          SUM(CASE WHEN ISNULL(p.ArtistCnt, 0) > 1 THEN 1 ELSE 0 END) AS sharedApprovedShots,
          SUM(CASE WHEN ISNULL(p.ArtistCnt, 0) > 1 THEN p.ArtistCnt - 1 ELSE 0 END) AS sharedExtraContributions,
          SUM(CASE WHEN ISNULL(p.ArtistCnt, 0) = 0 THEN 1 ELSE 0 END) AS unattributedApprovedShots
        FROM ApprovedShotBase b
        LEFT JOIN ApprovedShotArtistPairs p ON b.StageId = p.StageId AND b.ShotID = p.ShotID
        GROUP BY b.StageId
      ),
      StageReworks AS (
        SELECT
          t.WorkflowStageID AS StageId,
          COUNT(DISTINCT CASE WHEN ${INTERNAL_KB_SQL('rw')} THEN rw.ReworkID END) AS internalKbs,
          COUNT(DISTINCT CASE WHEN ${CLIENT_KB_SQL('rw')} THEN rw.ReworkID END) AS clientKbs
        FROM TaskRework rw
        INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          AND ISNULL(rw.IsDeleted, 0) = 0
          ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
          ${stageTaskCond}
          ${hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        GROUP BY t.WorkflowStageID
      )
      SELECT
        w.StageId AS stageId,
        w.StageName AS stageName,
        ISNULL(sc.totalCompletedShots, 0) AS totalCompletedShots,
        ISNULL(sr.internalApprovedShots, 0) AS internalApprovedShots,
        ISNULL(sr.artistApprovedContributions, 0) AS artistApprovedContributions,
        ISNULL(sr.sharedApprovedShots, 0) AS sharedApprovedShots,
        ISNULL(sr.sharedExtraContributions, 0) AS sharedExtraContributions,
        ISNULL(sr.unattributedApprovedShots, 0) AS unattributedApprovedShots,
        ISNULL(srw.internalKbs, 0) AS internalKbs,
        ISNULL(srw.clientKbs, 0) AS clientKbs
      FROM WorkflowStageMaster w
      LEFT JOIN StageCompleted sc ON w.StageId = sc.StageId
      LEFT JOIN StageReviews sr ON w.StageId = sr.StageId
      LEFT JOIN StageReworks srw ON w.StageId = srw.StageId
      ${hasStageFilter ? 'WHERE w.StageId = @StageId' : ''}
      ORDER BY ISNULL(w.StageOrder, w.StageId) ASC, w.StageId ASC
    `),

    // 10. Section D (Artist View): Per-artist completed contributions, approved contributions, shared shots, KBs (includes inactive historical artists)
    createBoundReq().query(`
      ;WITH ApprovedStageShotCounts AS (
        SELECT
          t.WorkflowStageID AS StageId,
          t.ShotID,
          COUNT(DISTINCT ta.UserID) AS CompletedArtistsCount
        FROM TaskAssignment ta
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        INNER JOIN TaskReview tr ON tr.TaskID = t.TaskID AND tr.ReviewStatus = 'Approved'
        INNER JOIN UserMaster u ON ta.UserID = u.UserId
        LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster rl ON seq.ReelId = rl.ReelId
        LEFT JOIN ProjectMaster pm ON rl.ProjectId = pm.ProjectId
        WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          AND ta.StatusID = 4
          AND t.ShotID IS NOT NULL
          AND ${TRACKED_PRODUCTION_ROLE_WHERE}
          ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
          ${stageTaskCond}
          ${hasDateFilter ? 'AND tr.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        GROUP BY t.WorkflowStageID, t.ShotID
      ),
      ArtistAssign AS (
        SELECT
          ta.UserID,
          COUNT(DISTINCT CASE WHEN ta.StatusID = 4 AND t.ShotID IS NOT NULL THEN t.ShotID END) AS totalCompletedShots,
          COUNT(DISTINCT t.TaskID) AS totalTasks,
          COALESCE(SUM(ISNULL(ta.TargetHours, 0)), 0) AS targetHours
        FROM TaskAssignment ta
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        ${tWhereSql}
        GROUP BY ta.UserID
      ),
      ArtistReviews AS (
        SELECT
          perPair.UserID,
          COUNT(*) AS internalApprovedShots,
          SUM(CASE WHEN ISNULL(sc.CompletedArtistsCount, 1) > 1 THEN 1 ELSE 0 END) AS sharedApprovedShots
        FROM (
          SELECT DISTINCT ta.UserID, t.WorkflowStageID AS StageId, t.ShotID
          FROM TaskAssignment ta
          INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
          INNER JOIN TaskReview tr ON tr.TaskID = t.TaskID AND tr.ReviewStatus = 'Approved'
          LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
          LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
          LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
          LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
          WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
            AND ta.StatusID = 4
            AND t.ShotID IS NOT NULL
            ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
            ${stageTaskCond}
            ${hasDateFilter ? 'AND tr.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        ) perPair
        LEFT JOIN ApprovedStageShotCounts sc ON perPair.StageId = sc.StageId AND perPair.ShotID = sc.ShotID
        GROUP BY perPair.UserID
      ),
      ArtistReworks AS (
        SELECT
          rw.AssignedToUserID AS UserID,
          COUNT(DISTINCT CASE WHEN ${INTERNAL_KB_SQL('rw')} THEN rw.ReworkID END) AS internalKbs,
          COUNT(DISTINCT CASE WHEN ${CLIENT_KB_SQL('rw')} THEN rw.ReworkID END) AS clientKbs
        FROM TaskRework rw
        INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
          AND ISNULL(rw.IsDeleted, 0) = 0
          AND rw.AssignedToUserID IS NOT NULL
          ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
          ${stageTaskCond}
          ${hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        GROUP BY rw.AssignedToUserID
      ),
      ArtistTime AS (
        SELECT
          tl.UserID,
          COALESCE(SUM(
            CASE
              WHEN tl.EndTime IS NOT NULL THEN tl.HoursWorked
              ELSE DATEDIFF(SECOND, tl.StartTime, GETDATE()) / 3600.0
            END
          ), 0) AS actualHours
        FROM TimeLog tl
        LEFT JOIN TaskMaster t ON tl.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        ${timeLogWhereSql}
        GROUP BY tl.UserID
      )
      SELECT
        u.UserId AS artistId,
        u.FullName AS artistName,
        u.EmployeeCode AS employeeCode,
        ISNULL(u.IsActive, 0) AS isActive,
        ISNULL(w.StageId, 0) AS stageId,
        ISNULL(w.StageName, ISNULL(d.DepartmentName, 'Unassigned')) AS departmentName,
        ISNULL(aa.totalCompletedShots, 0) AS totalCompletedShots,
        ISNULL(aa.totalTasks, 0) AS totalTasks,
        ISNULL(ar.internalApprovedShots, 0) AS internalApprovedShots,
        ISNULL(ar.sharedApprovedShots, 0) AS sharedApprovedShots,
        ISNULL(arw.internalKbs, 0) AS internalKbs,
        ISNULL(arw.clientKbs, 0) AS clientKbs,
        ISNULL(aa.targetHours, 0) AS targetHours,
        ISNULL(atlog.actualHours, 0) AS actualHours
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      LEFT JOIN WorkflowStageMaster w ON (
        LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
        OR (LOWER(LTRIM(RTRIM(d.DepartmentName))) = 'compositing' AND LOWER(LTRIM(RTRIM(w.StageName))) = 'comp')
      )
      LEFT JOIN ArtistAssign aa ON u.UserId = aa.UserID
      LEFT JOIN ArtistReviews ar ON u.UserId = ar.UserID
      LEFT JOIN ArtistReworks arw ON u.UserId = arw.UserID
      LEFT JOIN ArtistTime atlog ON u.UserId = atlog.UserID
      WHERE ${TRACKED_PRODUCTION_ROLE_WHERE}
        ${hasStageFilter ? 'AND (ISNULL(aa.totalTasks, 0) > 0 OR ISNULL(ar.internalApprovedShots, 0) > 0 OR ISNULL(arw.internalKbs, 0) > 0 OR ISNULL(arw.clientKbs, 0) > 0 OR ISNULL(atlog.actualHours, 0) > 0 OR (w.StageId = @StageId AND ISNULL(u.IsActive, 0) = 1))' : ''}
      ORDER BY ISNULL(aa.totalCompletedShots, 0) DESC, ISNULL(ar.internalApprovedShots, 0) DESC, u.FullName ASC
    `),

    // 11. Client Workflow Summary (shared helper reading ShotClientSubmission when migrated)
    getClientWorkflowSummary(pool, {
      projectId: resolvedProjectId ? String(resolvedProjectId) : 'all',
      stageId: resolvedStageId ? String(resolvedStageId) : 'all',
      dateRange,
      startDate,
      endDate
    })
  ]);

  const kpiProj = kpiProjectsShots.recordset?.[0] || { totalProjects: 0, totalShots: 0, totalReels: 0 };
  const kpiTask = kpiTasks.recordset?.[0] || {
    totalTasks: 0, activeProjectCount: 0, unassignedTasks: 0, assignedTasks: 0, inProgressTasks: 0,
    reviewTasks: 0, completedTasks: 0, reworkTasks: 0, totalEstimatedHours: 0, completedEstimatedHours: 0,
    totalTargetHours: 0, totalTaskShots: 0, completedShots: 0
  };

  const totalTasks = kpiTask.totalTasks || 0;
  const completedTasks = kpiTask.completedTasks || 0;
  const overallCompletion = totalTasks > 0 ? Number(((completedTasks / totalTasks) * 100).toFixed(1)) : 0;

  const totalShots = (hasStageFilter || hasDateFilter)
    ? (kpiTask.totalTaskShots || 0)
    : (kpiProj.totalShots || 0);
  const completedShots = kpiTask.completedShots || 0;
  const shotCompletionRate = totalShots > 0 ? Number(((completedShots / totalShots) * 100).toFixed(1)) : 0;
  const activeProjects = (hasStageFilter || hasDateFilter) && !hasProjectFilter
    ? (kpiTask.activeProjectCount || 0)
    : (kpiProj.totalProjects || 0);

  const totalEstBid = Number(((kpiTask.totalEstimatedHours || 0) / 8.0).toFixed(2));
  const totalCompletedBid = Number(((kpiTask.completedEstimatedHours || 0) / 8.0).toFixed(2));
  const totalTgtBid = Number(((kpiTask.totalTargetHours || 0) / 8.0).toFixed(2));
  const totalActBid = Number(((timeLogRes.recordset?.[0]?.totalActualHours || 0) / 8.0).toFixed(2));
  const totalRemBid = Number((totalTgtBid - totalActBid).toFixed(2));

  // Project-wise & Artist-wise Break/Idle aggregation (strictly attributed only when RelatedProjectID is recorded)
  const wsTableExists = await hasWorkStatusTable(pool);
  const wsProjMap = new Map();
  let artistBreakIdleBreakdown = [];
  let breakIdleSummary = {
    totalBreakHours: 0,
    totalIdleHours: 0,
    attributedBreakHours: 0,
    attributedIdleHours: 0,
    unassociatedBreakHours: 0,
    unassociatedIdleHours: 0
  };

  if (wsTableExists) {
    const wsWhere = [];
    if (hasProjectFilter) wsWhere.push('ws.RelatedProjectID = @ProjectId');
    if (hasDateFilter) wsWhere.push('ws.WorkDate >= @StartWorkDate AND ws.WorkDate <= @EndWorkDate');
    const wsWhereSql = wsWhere.length ? `WHERE ${wsWhere.join(' AND ')}` : '';
    const durExpr = WS_DURATION_SEC_SQL('ws');

    const createWsReq = () => {
      const r = pool.request();
      if (hasProjectFilter) r.input('ProjectId', sql.BigInt, resolvedProjectId);
      if (hasDateFilter) {
        r.input('StartWorkDate', sql.Date, startDateStr);
        r.input('EndWorkDate', sql.Date, endDateStr);
      }
      return r;
    };

    const [wsProjRes, wsArtistRes] = await Promise.all([
      createWsReq().query(`
        SELECT
          ws.RelatedProjectID AS projectId,
          SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0 AS breakHours,
          SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0 AS idleHours
        FROM ArtistWorkStatusLog ws
        WHERE ws.RelatedProjectID IS NOT NULL
          ${hasProjectFilter ? 'AND ws.RelatedProjectID = @ProjectId' : ''}
          ${hasDateFilter ? 'AND ws.WorkDate >= @StartWorkDate AND ws.WorkDate <= @EndWorkDate' : ''}
        GROUP BY ws.RelatedProjectID
      `),
      createWsReq().query(`
        SELECT
          u.UserId AS artistId,
          u.FullName AS artistName,
          u.EmployeeCode AS employeeCode,
          ISNULL(d.DepartmentName, 'Unassigned') AS departmentName,
          ws.RelatedProjectID AS projectId,
          ISNULL(pm.ProjectCode, 'UNASSOCIATED') AS projectCode,
          ISNULL(pm.ProjectName, 'Unassociated (No Active Task)') AS projectName,
          SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0 AS breakHours,
          SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0 AS idleHours
        FROM ArtistWorkStatusLog ws
        INNER JOIN UserMaster u ON ws.UserID = u.UserId
        LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
        LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
        LEFT JOIN ProjectMaster pm ON ws.RelatedProjectID = pm.ProjectId
        ${wsWhereSql}${wsWhereSql ? ' AND' : 'WHERE'} ${TRACKED_PRODUCTION_ROLE_WHERE}
        GROUP BY u.UserId, u.FullName, u.EmployeeCode, d.DepartmentName, ws.RelatedProjectID, pm.ProjectCode, pm.ProjectName
        ORDER BY u.FullName ASC, pm.ProjectName ASC
      `)
    ]);

    (wsProjRes.recordset || []).forEach(row => {
      wsProjMap.set(Number(row.projectId), {
        breakHours: Number(Number(row.breakHours || 0).toFixed(2)),
        idleHours: Number(Number(row.idleHours || 0).toFixed(2))
      });
    });

    artistBreakIdleBreakdown = (wsArtistRes.recordset || []).map(row => {
      const bHrs = Number(Number(row.breakHours || 0).toFixed(2));
      const iHrs = Number(Number(row.idleHours || 0).toFixed(2));
      const isAssociated = row.projectId !== null && row.projectId !== undefined;
      breakIdleSummary.totalBreakHours += bHrs;
      breakIdleSummary.totalIdleHours += iHrs;
      if (isAssociated) {
        breakIdleSummary.attributedBreakHours += bHrs;
        breakIdleSummary.attributedIdleHours += iHrs;
      } else {
        breakIdleSummary.unassociatedBreakHours += bHrs;
        breakIdleSummary.unassociatedIdleHours += iHrs;
      }
      return {
        artistId: Number(row.artistId),
        artistName: row.artistName,
        employeeCode: row.employeeCode || '-',
        departmentName: row.departmentName,
        projectId: isAssociated ? Number(row.projectId) : null,
        projectCode: row.projectCode,
        projectName: row.projectName,
        breakHours: bHrs,
        idleHours: iHrs
      };
    });

    breakIdleSummary = {
      totalBreakHours: Number(breakIdleSummary.totalBreakHours.toFixed(2)),
      totalIdleHours: Number(breakIdleSummary.totalIdleHours.toFixed(2)),
      attributedBreakHours: Number(breakIdleSummary.attributedBreakHours.toFixed(2)),
      attributedIdleHours: Number(breakIdleSummary.attributedIdleHours.toFixed(2)),
      unassociatedBreakHours: Number(breakIdleSummary.unassociatedBreakHours.toFixed(2)),
      unassociatedIdleHours: Number(breakIdleSummary.unassociatedIdleHours.toFixed(2))
    };
  }

  const projectRows = (projectProduction.recordset || []).map(p => {
    const pTotal = p.totalTasks || 0;
    const pDone = p.completedTasks || 0;
    const estBid = Number(((p.estimatedHours || 0) / 8.0).toFixed(2));
    const tgtBid = Number(((p.targetHours || 0) / 8.0).toFixed(2));
    const actBid = Number(((p.actualHours || 0) / 8.0).toFixed(2));
    const remBid = Number((tgtBid - actBid).toFixed(2));
    const wsProj = wsProjMap.get(Number(p.id)) || { breakHours: 0, idleHours: 0 };

    return {
      id: p.id,
      projectCode: p.projectCode,
      projectName: p.projectName,
      status: p.status || null,
      reels: p.totalReels || 0,
      shots: p.totalShots || 0,
      tasks: pTotal,
      unassigned: p.unassignedTasks || 0,
      assigned: p.assignedTasks || 0,
      inProgress: p.inProgressTasks || 0,
      wip: (p.assignedTasks || 0) + (p.inProgressTasks || 0),
      pendingReview: p.reviewTasks || 0,
      rework: p.reworkTasks || 0,
      completed: pDone,
      completionRate: pTotal > 0 ? Number(((pDone / pTotal) * 100).toFixed(1)) : 0,
      estimatedHours: p.estimatedHours || 0,
      estimatedBid: estBid,
      targetBid: tgtBid,
      actualBid: actBid,
      remainingBid: remBid,
      breakHours: wsProj.breakHours,
      idleHours: wsProj.idleHours
    };
  });

  const visibleDepartments = hasStageFilter
    ? departmentsList.filter((d) => d.stageId === resolvedStageId)
    : departmentsList;

  const dbDeptMap = new Map();
  (deptBreakdown.recordset || []).forEach(d => {
    if (d.stageId !== null && d.stageId !== undefined) {
      dbDeptMap.set(String(d.stageId), d);
    }
    if (d.stageName) {
      dbDeptMap.set(String(d.stageName).toLowerCase(), d);
    }
  });

  const departmentStatus = visibleDepartments.map(deptObj => {
    let key = String(deptObj.stageName || '').toLowerCase();
    if (key === 'comp') key = 'compositing';
    const found = dbDeptMap.get(String(deptObj.stageId)) || dbDeptMap.get(String(deptObj.stageName || '').toLowerCase()) || dbDeptMap.get(key);

    const total = found ? (found.totalTasks || 0) : 0;
    const done = found ? (found.completedTasks || 0) : 0;
    const estBid = found ? Number(((found.estimatedHours || 0) / 8.0).toFixed(2)) : 0;
    const completedBid = found ? Number(((found.completedEstimatedHours || 0) / 8.0).toFixed(2)) : 0;
    const tgtBid = found ? Number(((found.targetHours || 0) / 8.0).toFixed(2)) : 0;
    const actBid = found ? Number(((found.actualHours || 0) / 8.0).toFixed(2)) : 0;
    const remBid = Number((tgtBid - actBid).toFixed(2));

    return {
      stageId: deptObj.stageId,
      department: deptObj.stageName,
      totalTasks: total,
      unassigned: found ? (found.unassignedTasks || 0) : 0,
      assigned: found ? (found.assignedTasks || 0) : 0,
      inProgress: found ? (found.inProgressTasks || 0) : 0,
      wip: found ? ((found.assignedTasks || 0) + (found.inProgressTasks || 0)) : 0,
      pendingReview: found ? (found.reviewTasks || 0) : 0,
      rework: found ? (found.reworkTasks || 0) : 0,
      completed: done,
      completionRate: total > 0 ? Number(((done / total) * 100).toFixed(1)) : 0,
      estimatedBid: estBid,
      completedBid,
      targetBid: tgtBid,
      actualBid: actBid,
      remainingBid: remBid
    };
  });

  // Quality Summary (Section C)
  const qRaw = qualitySummaryRes.recordset?.[0] || {};
  const internalApprovedShots = Number(qRaw.internalApprovedShots || 0);
  const internalKbs = Number(qRaw.internalKbs || 0);
  const uniqueKbShots = Number(qRaw.uniqueKbShots || 0);
  const openKbShots = Number(qRaw.openKbShots || 0);
  const alreadyApprovedKbShots = Math.max(0, uniqueKbShots - openKbShots);
  const clientWfEnabled = Boolean(clientWfSummary?.schemaSupported);
  const clientKbs = clientWfEnabled ? Number(clientWfSummary.clientKbs || 0) : Number(qRaw.clientKbs || 0);
  const qualityApprovalRate = (internalApprovedShots + internalKbs) > 0
    ? Number(((internalApprovedShots * 100.0) / (internalApprovedShots + internalKbs)).toFixed(1))
    : null;

  const qualitySummary = {
    internalApprovedShots,
    internalKbs,
    uniqueKbShots,
    openKbShots,
    alreadyApprovedKbShots,
    internalApprovalRate: qualityApprovalRate,
    clientSentShots: clientWfEnabled ? clientWfSummary.clientSentShots : null,
    clientReviewPending: clientWfEnabled ? clientWfSummary.clientReviewPending : null,
    clientApprovedShots: clientWfEnabled ? clientWfSummary.clientApprovedShots : null,
    clientKbs,
    schemaSupport: {
      internalApprovedShots: true,
      internalKbs: true,
      clientSentShots: clientWfEnabled,
      clientReviewPending: clientWfEnabled,
      clientApprovedShots: clientWfEnabled,
      clientKbs: true,
      clientWorkflowNote: clientWfEnabled
        ? 'Client metrics reflect unique active shots from ShotClientSubmission and genuine CLIENT_REVISION decisions.'
        : 'Client Sent, Client Review Pending, and Client Approved metrics are not tracked as distinct workflow states/timestamps in the current SQL schema and are shown as N/A.'
    }
  };

  // Department & Artist Performance (Section D)
  const clientStageMap = new Map((clientWfSummary?.byStage || []).map((st) => [Number(st.stageId), st]));
  const deptStatById = new Map(departmentStatus.map((d) => [Number(d.stageId), d]));
  const perfDepartments = (deptPerfRes.recordset || []).map((row) => {
    const stageNum = Number(row.stageId);
    const stat = deptStatById.get(stageNum);
    const stgClient = clientStageMap.get(stageNum);
    const compShots = Number(row.totalCompletedShots || 0);
    const intApproved = Number(row.internalApprovedShots || 0);
    const artistContribs = Number(row.artistApprovedContributions || 0);
    const sharedShots = Number(row.sharedApprovedShots || 0);
    const extraShared = Number(row.sharedExtraContributions || 0);
    const unattributedApproved = Number(row.unattributedApprovedShots || 0);
    const intKbs = Number(row.internalKbs || 0);
    const cliApproved = clientWfEnabled ? (stgClient ? stgClient.clientApprovedShots : 0) : null;
    const cliKbs = clientWfEnabled ? (stgClient ? stgClient.clientKbs : 0) : Number(row.clientKbs || 0);
    const totalKbs = intKbs + cliKbs;
    const approvalRate = (intApproved + intKbs) > 0
      ? Number(((intApproved * 100.0) / (intApproved + intKbs)).toFixed(1))
      : null;
    const kickbackRate = (compShots + totalKbs) > 0
      ? Number(((totalKbs * 100.0) / (compShots + totalKbs)).toFixed(1))
      : 0;

    return {
      stageId: stageNum,
      department: row.stageName,
      totalCompletedShots: compShots,
      totalTasks: stat ? stat.totalTasks : 0,
      completedTasks: stat ? stat.completed : 0,
      internalApprovedShots: intApproved,
      artistApprovedContributions: artistContribs,
      sharedApprovedShots: sharedShots,
      sharedExtraContributions: extraShared,
      unattributedApprovedShots: unattributedApproved,
      internalKbs: intKbs,
      clientApprovedShots: cliApproved,
      clientKbs: cliKbs,
      totalKbs,
      approvalRate,
      kickbackRate,
      highKickback: totalKbs > 0 && (totalKbs >= 3 || kickbackRate >= 20),
      assignedBid: stat ? stat.targetBid : 0,
      utilizedBid: stat ? stat.actualBid : 0
    };
  });

  const perfArtists = (artistPerfRes.recordset || [])
    .map((row) => {
      const compShots = Number(row.totalCompletedShots || 0);
      const intApproved = Number(row.internalApprovedShots || 0);
      const sharedShots = Number(row.sharedApprovedShots || 0);
      const intKbs = Number(row.internalKbs || 0);
      const cliKbs = Number(row.clientKbs || 0);
      const totalKbs = intKbs + cliKbs;
      const assignedBid = Number((Number(row.targetHours || 0) / 8.0).toFixed(2));
      const utilizedBid = Number((Number(row.actualHours || 0) / 8.0).toFixed(2));
      const totalTasksCount = Number(row.totalTasks || 0);
      const approvalRate = (intApproved + intKbs) > 0
        ? Number(((intApproved * 100.0) / (intApproved + intKbs)).toFixed(1))
        : null;
      const kickbackRate = (compShots + totalKbs) > 0
        ? Number(((totalKbs * 100.0) / (compShots + totalKbs)).toFixed(1))
        : 0;

      return {
        artistId: Number(row.artistId),
        artistName: row.artistName,
        employeeCode: row.employeeCode || '-',
        isActive: Boolean(row.isActive),
        stageId: Number(row.stageId || 0),
        department: row.departmentName || 'Unassigned',
        totalCompletedShots: compShots,
        totalTasks: totalTasksCount,
        internalApprovedShots: intApproved,
        sharedApprovedShots: sharedShots,
        internalKbs: intKbs,
        clientApprovedShots: null,
        clientKbs: cliKbs,
        totalKbs,
        approvalRate,
        kickbackRate,
        highKickback: totalKbs > 0 && (totalKbs >= 3 || kickbackRate >= 20),
        assignedBid,
        utilizedBid
      };
    })
    .filter((a) => (
      a.totalCompletedShots > 0 ||
      a.totalTasks > 0 ||
      a.internalApprovedShots > 0 ||
      a.totalKbs > 0 ||
      a.assignedBid > 0 ||
      a.utilizedBid > 0
    ));

  const perfReconciliation = {
    uniqueDeptApprovedShots: perfDepartments.reduce((s, d) => s + d.internalApprovedShots, 0),
    artistApprovedContributions: perfDepartments.reduce((s, d) => s + d.artistApprovedContributions, 0),
    sharedApprovedShots: perfDepartments.reduce((s, d) => s + d.sharedApprovedShots, 0),
    extraSharedContributions: perfDepartments.reduce((s, d) => s + d.sharedExtraContributions, 0),
    inactiveArtistCount: perfArtists.filter((a) => !a.isActive).length,
    inactiveArtistApprovedContributions: perfArtists
      .filter((a) => !a.isActive)
      .reduce((s, a) => s + a.internalApprovedShots, 0)
  };

  const unassignedTasks = kpiTask.unassignedTasks || 0;
  const pendingReviews = kpiTask.reviewTasks || 0;
  const overdueTasks = overdueRes.recordset?.[0]?.cnt || 0;
  const blockedTasks = kpiTask.reworkTasks || 0;

  return {
    success: true,
    filter: {
      projectId: resolvedProjectId ? String(resolvedProjectId) : 'all',
      departmentId: resolvedStageId ? String(resolvedStageId) : 'all',
      stageId: resolvedStageId ? String(resolvedStageId) : 'all',
      dateRange: dateRange || 'all',
      startDate: startDateStr,
      endDate: endDateStr,
      appliedDateRangeText,
      timezone: 'Asia/Kolkata'
    },
    projectsList,
    departmentsList,
    kpi: {
      activeProjects,
      totalReels: kpiProj.totalReels || 0,
      totalShots,
      completedShots,
      shotCompletionRate,
      activeTasks: totalTasks,
      overallCompletion,
      totalEstimatedBid: totalEstBid,
      totalCompletedBid,
      totalTargetBid: totalTgtBid,
      totalActualBid: totalActBid,
      totalRemainingBid: totalRemBid,
      pendingReviews
    },
    projectProduction: projectRows,
    departmentStatus,
    qualitySummary,
    performance: {
      departments: perfDepartments,
      artists: perfArtists,
      reconciliation: perfReconciliation
    },
    attentionRequired: {
      unassignedTasks,
      pendingReviews,
      overdueTasks,
      blockedTasks
    },
    bidVsActual: {
      totalBidHours: kpiTask.totalEstimatedHours || 0,
      totalActualHours: timeLogRes.recordset?.[0]?.totalActualHours || 0,
      totalEstimatedBid: totalEstBid,
      totalCompletedBid,
      totalTargetBid: totalTgtBid,
      totalActualBid: totalActBid,
      totalRemainingBid: totalRemBid,
      hasReliableLogs: true
    },
    breakIdleSummary,
    artistBreakIdleBreakdown
  };
}

/**
 * Lightweight shot-level drilldown for Section D Artist row click.
 * Reuses active dashboard Project / Stage / IST Date Range filters.
 */
async function getDashboardArtistShots(artistId, { projectId, departmentId, stageId, dateRange, startDate, endDate } = {}) {
  const pool = await sql.connect(config);
  const parsedArtistId = parseInt(artistId, 10);
  if (isNaN(parsedArtistId) || parsedArtistId <= 0) {
    const err = new Error('Invalid artistId parameter.');
    err.statusCode = 400;
    throw err;
  }

  let resolvedProjectId = null;
  let hasProjectFilter = false;
  if (projectId !== undefined && projectId !== null && projectId !== '' && String(projectId).toLowerCase() !== 'all') {
    const parsedProj = parseInt(projectId, 10);
    if (!isNaN(parsedProj) && parsedProj > 0) {
      resolvedProjectId = parsedProj;
      hasProjectFilter = true;
    }
  }

  let resolvedStageId = null;
  let hasStageFilter = false;
  const rawStage = (stageId !== undefined && stageId !== null && stageId !== '' && String(stageId).toLowerCase() !== 'all') ? stageId : departmentId;
  if (rawStage !== undefined && rawStage !== null && rawStage !== '' && String(rawStage).toLowerCase() !== 'all') {
    const parsedStage = parseInt(rawStage, 10);
    if (!isNaN(parsedStage) && parsedStage > 0) {
      resolvedStageId = parsedStage;
      hasStageFilter = true;
    }
  }

  const dateWindow = resolveIstDashboardDateRange({ dateRange, startDate, endDate });
  const { hasDateFilter, startDateStr, endDateStr, startDT, endDT } = dateWindow;

  const userRes = await pool.request()
    .input('ArtistId', sql.BigInt, parsedArtistId)
    .query(`
      SELECT TOP 1
        u.UserId AS artistId,
        u.FullName AS artistName,
        u.EmployeeCode AS employeeCode,
        ISNULL(u.IsActive, 0) AS isActive,
        ISNULL(d.DepartmentName, 'Unassigned') AS departmentName
      FROM UserMaster u
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE u.UserId = @ArtistId
    `);

  const rawArtist = userRes.recordset?.[0] || null;
  if (!rawArtist) {
    const err = new Error('Artist not found.');
    err.statusCode = 404;
    throw err;
  }
  const artist = {
    ...rawArtist,
    isActive: Boolean(rawArtist.isActive)
  };

  const req = pool.request().input('ArtistId', sql.BigInt, parsedArtistId);
  if (hasProjectFilter) req.input('ProjectId', sql.BigInt, resolvedProjectId);
  if (hasStageFilter) req.input('StageId', sql.BigInt, resolvedStageId);
  if (hasDateFilter) {
    req.input('StartDTStr', sql.VarChar(30), startDT);
    req.input('EndDTStr', sql.VarChar(30), endDT);
    req.input('StartWorkDate', sql.Date, startDateStr);
    req.input('EndWorkDate', sql.Date, endDateStr);
  }

  const shotsRes = await req.query(`
    SELECT
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      sm.ShotId AS shotId,
      ISNULL(sm.ShotCode, t.TaskName) AS shotCode,
      pm.ProjectId AS projectId,
      ISNULL(pm.ProjectCode, '-') AS projectCode,
      ISNULL(pm.ProjectName, '-') AS projectName,
      w.StageId AS stageId,
      ISNULL(w.StageName, '-') AS stageName,
      ISNULL(stAssign.StatusName, ISNULL(stTask.StatusName, 'Assigned')) AS statusName,
      ta.StatusID AS assignmentStatusId,
      ISNULL(ta.TargetHours, 0) AS targetHours,
      ISNULL(tl.actualHours, 0) AS actualHours,
      ISNULL(rv.approvedCount, 0) AS approvedReviewCount,
      ISNULL(sc.assignCount, 1) AS sharedArtistCount,
      ISNULL(rw.internalKbCount, 0) AS internalKbs,
      ISNULL(rw.clientKbCount, 0) AS clientKbs
    FROM TaskAssignment ta
    INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
    LEFT JOIN (
      SELECT TaskID, COUNT(DISTINCT UserID) AS assignCount
      FROM TaskAssignment
      GROUP BY TaskID
    ) sc ON t.TaskID = sc.TaskID
    LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
    LEFT JOIN StatusMaster stAssign ON ta.StatusID = stAssign.StatusId
    LEFT JOIN StatusMaster stTask ON t.StatusID = stTask.StatusId
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN (
      SELECT TaskID, UserID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualHours
      FROM TimeLog
      WHERE UserID = @ArtistId
        ${hasDateFilter ? 'AND WorkDate >= @StartWorkDate AND WorkDate <= @EndWorkDate' : ''}
      GROUP BY TaskID, UserID
    ) tl ON t.TaskID = tl.TaskID
    LEFT JOIN (
      SELECT TaskID, COUNT(*) AS approvedCount
      FROM TaskReview
      WHERE ReviewStatus = 'Approved'
        ${hasDateFilter ? 'AND ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
      GROUP BY TaskID
    ) rv ON t.TaskID = rv.TaskID
    LEFT JOIN (
      SELECT
        TaskID,
        SUM(CASE WHEN ${INTERNAL_KB_SQL('')} THEN 1 ELSE 0 END) AS internalKbCount,
        SUM(CASE WHEN ${CLIENT_KB_SQL('')} THEN 1 ELSE 0 END) AS clientKbCount
      FROM TaskRework
      WHERE ISNULL(IsDeleted, 0) = 0
        AND AssignedToUserID = @ArtistId
        ${hasDateFilter ? 'AND RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
      GROUP BY TaskID
    ) rw ON t.TaskID = rw.TaskID
    WHERE ta.UserID = @ArtistId
      AND (t.IsActive = 1 OR t.IsActive IS NULL)
      AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
      ${hasStageFilter ? 'AND t.WorkflowStageID = @StageId' : ''}
      ${hasDateFilter ? 'AND t.CreatedDate >= CAST(@StartDTStr AS DATETIME2) AND t.CreatedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
    ORDER BY ta.StatusID DESC, sm.ShotCode ASC, t.TaskID DESC
  `);

  const shots = (shotsRes.recordset || []).map((r) => ({
    taskId: Number(r.taskId),
    taskCode: r.taskCode,
    shotId: r.shotId ? Number(r.shotId) : null,
    shotCode: r.shotCode,
    projectId: r.projectId ? Number(r.projectId) : null,
    projectCode: r.projectCode,
    projectName: r.projectName,
    stageId: r.stageId ? Number(r.stageId) : null,
    stageName: r.stageName,
    statusName: r.statusName,
    isCompleted: Number(r.assignmentStatusId) === 4,
    internalApproved: Number(r.approvedReviewCount || 0) > 0 && Number(r.assignmentStatusId) === 4,
    sharedArtistCount: Number(r.sharedArtistCount || 1),
    targetBid: Number((Number(r.targetHours || 0) / 8.0).toFixed(2)),
    utilizedBid: Number((Number(r.actualHours || 0) / 8.0).toFixed(2)),
    internalKbs: Number(r.internalKbs || 0),
    clientKbs: Number(r.clientKbs || 0)
  }));

  return {
    success: true,
    artist,
    shots
  };
}

/**
 * Resolves authoritative role and department stage scope for /api/reports/department-progress.
 * Always verifies active user, role, and HomeDepartmentId -> WorkflowStageMaster mapping in SQL.
 */
async function resolveDepartmentProgressScope(pool, reqUser, requestedFilters = {}) {
  if (!reqUser || !reqUser.userId) {
    const err = new Error('Authentication required.');
    err.statusCode = 401;
    throw err;
  }

  const userReq = pool.request();
  userReq.input('UserId', sql.BigInt, reqUser.userId);
  const userRes = await userReq.query(`
    SELECT TOP 1
      u.UserId,
      u.IsActive,
      u.HomeDepartmentId,
      r.RoleName,
      d.DepartmentName,
      w.StageId AS MappedStageId,
      w.StageName AS MappedStageName
    FROM UserMaster u
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    LEFT JOIN WorkflowStageMaster w
      ON (
        LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
        OR (LOWER(LTRIM(RTRIM(d.DepartmentName))) = 'compositing' AND LOWER(LTRIM(RTRIM(w.StageName))) = 'comp')
      )
    WHERE u.UserId = @UserId
  `);

  const dbUser = userRes.recordset?.[0];
  if (!dbUser || !Boolean(dbUser.IsActive)) {
    const err = new Error('Account is inactive or not found.');
    err.statusCode = 403;
    throw err;
  }

  const roleName = String(dbUser.RoleName || '').trim();
  const isStudioMgmt = ['Super Admin', 'Admin', 'Production Head', 'Project Manager'].includes(roleName);
  const isLead = ['Team Lead', 'Lead', 'Department Supervisor'].includes(roleName);

  const reqStageRaw = requestedFilters.stageId;
  const reqDeptRaw = requestedFilters.departmentId;
  const reqStageNameRaw = requestedFilters.stage || requestedFilters.department;

  let requestedStageId = null;
  if (reqStageRaw !== undefined && reqStageRaw !== null && reqStageRaw !== '' && String(reqStageRaw).toLowerCase() !== 'all') {
    const parsed = parseInt(reqStageRaw, 10);
    if (isNaN(parsed) || parsed <= 0) {
      const err = new Error('Invalid stageId parameter.');
      err.statusCode = 400;
      throw err;
    }
    requestedStageId = parsed;
  }

  let requestedDeptId = null;
  if (reqDeptRaw !== undefined && reqDeptRaw !== null && reqDeptRaw !== '' && String(reqDeptRaw).toLowerCase() !== 'all') {
    const parsed = parseInt(reqDeptRaw, 10);
    if (isNaN(parsed) || parsed <= 0) {
      const err = new Error('Invalid departmentId parameter.');
      err.statusCode = 400;
      throw err;
    }
    requestedDeptId = parsed;
  }

  if (isStudioMgmt) {
    let filterStageId = requestedStageId;
    if (!filterStageId && requestedDeptId) {
      const dRes = await pool.request()
        .input('DeptId', sql.BigInt, requestedDeptId)
        .query(`
          SELECT TOP 1 w.StageId
          FROM DepartmentMaster d
          LEFT JOIN WorkflowStageMaster w
            ON (
              LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
              OR (LOWER(LTRIM(RTRIM(d.DepartmentName))) = 'compositing' AND LOWER(LTRIM(RTRIM(w.StageName))) = 'comp')
            )
          WHERE d.DepartmentId = @DeptId
        `);
      filterStageId = dRes.recordset?.[0]?.StageId ? Number(dRes.recordset[0].StageId) : null;
    }
    return {
      scopeLevel: 'studio',
      roleName,
      departmentId: requestedDeptId,
      departmentName: 'All Departments',
      stageId: filterStageId,
    };
  }

  if (isLead) {
    const ownDeptId = dbUser.HomeDepartmentId ? Number(dbUser.HomeDepartmentId) : null;
    const ownStageId = dbUser.MappedStageId ? Number(dbUser.MappedStageId) : null;
    const ownDeptName = String(dbUser.DepartmentName || dbUser.MappedStageName || '').trim();

    if (!ownDeptId || !ownStageId) {
      const err = new Error('Forbidden: Your Lead account is not mapped to an active production department.');
      err.statusCode = 403;
      throw err;
    }

    if (requestedDeptId !== null && requestedDeptId !== ownDeptId) {
      const err = new Error(`Forbidden: Department Leads can only access progress for ${ownDeptName}.`);
      err.statusCode = 403;
      throw err;
    }

    if (requestedStageId !== null && requestedStageId !== ownStageId) {
      const err = new Error(`Forbidden: Department Leads can only access stage progress for ${ownDeptName}.`);
      err.statusCode = 403;
      throw err;
    }

    if (reqStageNameRaw && String(reqStageNameRaw).trim() !== '' && String(reqStageNameRaw).trim().toLowerCase() !== 'all') {
      const cleanReqName = String(reqStageNameRaw).trim().toLowerCase();
      const ownStageNorm = String(dbUser.MappedStageName || ownDeptName).trim().toLowerCase();
      const matchesOwn = cleanReqName === ownStageNorm || cleanReqName === ownDeptName.toLowerCase();
      if (!matchesOwn) {
        const err = new Error(`Forbidden: Department Leads can only access progress for ${ownDeptName}.`);
        err.statusCode = 403;
        throw err;
      }
    }

    return {
      scopeLevel: 'department',
      roleName,
      departmentId: ownDeptId,
      departmentName: ownDeptName,
      stageId: ownStageId,
    };
  }

  const err = new Error('Forbidden: You do not have permission to access Department Progress.');
  err.statusCode = 403;
  throw err;
}

/**
 * Phase 2 — Department Production Progress
 */
async function getDepartmentProgressReport({ projectId, dateRange, startDate, endDate, stageId, departmentId, stage, department, reqUser } = {}) {
  const pool = await sql.connect(config);
  const scope = await resolveDepartmentProgressScope(pool, reqUser, { stageId, departmentId, stage, department });
  const request = pool.request();

  const where = [];
  const taskJoinConditions = [
    't.WorkflowStageID = w.StageId',
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'
  ];

  if (scope.stageId) {
    request.input('AuthorizedStageId', sql.BigInt, scope.stageId);
    where.push('w.StageId = @AuthorizedStageId');
  }

  if (projectId && projectId !== 'all') {
    request.input('ProjectId', sql.BigInt, projectId);
    where.push('pm.ProjectId = @ProjectId');
  }

  if (dateRange && dateRange !== 'all') {
    const now = new Date();
    let startD = null;
    let endD = null;
    if (dateRange === 'today') {
      startD = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      endD = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    } else if (dateRange === 'this_week') {
      const day = now.getDay();
      const diff = now.getDate() - day + (day === 0 ? -6 : 1);
      startD = new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0);
      endD = new Date(now.getFullYear(), now.getMonth(), diff + 6, 23, 59, 59, 999);
    } else if (dateRange === 'this_month') {
      startD = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
      endD = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    } else if (dateRange === 'custom' && startDate && endDate) {
      startD = new Date(startDate + 'T00:00:00');
      endD = new Date(endDate + 'T23:59:59');
    }

    if (startD && endD && !isNaN(startD.getTime()) && !isNaN(endD.getTime())) {
      request.input('StartDate', sql.DateTime2, startD);
      request.input('EndDate', sql.DateTime2, endD);
      where.push('t.CreatedDate >= @StartDate AND t.CreatedDate <= @EndDate');
    }
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const query = `
    SELECT
      w.StageId AS stageId,
      ISNULL(w.StageName, 'General') AS stageName,
      COUNT(DISTINCT t.TaskID) AS totalTasks,
      SUM(CASE WHEN t.TaskID IS NOT NULL AND (ta.AssignmentCount IS NULL OR ta.AssignmentCount = 0) AND ISNULL(t.StatusID, 1) != 4 THEN 1 ELSE 0 END) AS unassignedTasks,
      SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 1 THEN 1 ELSE 0 END) AS assignedTasks,
      SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 2 THEN 1 ELSE 0 END) AS inProgressTasks,
      SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 3 THEN 1 ELSE 0 END) AS reviewTasks,
      SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 5 THEN 1 ELSE 0 END) AS reworkTasks,
      SUM(CASE WHEN t.TaskID IS NOT NULL AND (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completedTasks,
      COALESCE(SUM(t.EstimatedHours), 0) AS estimatedHours,
      COALESCE(SUM(ta.TargetHours), 0) AS targetHours,
      COALESCE(SUM(tl.actualWorkedHours), 0) AS actualHours
    FROM WorkflowStageMaster w
    LEFT JOIN TaskMaster t ON ${taskJoinConditions.join(' AND ')}
    LEFT JOIN (
      SELECT TaskID, SUM(TargetHours) AS TargetHours, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta ON t.TaskID = ta.TaskID
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN (
      SELECT TaskID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualWorkedHours
      FROM TimeLog
      GROUP BY TaskID
    ) tl ON t.TaskID = tl.TaskID
    ${whereSql}
    GROUP BY w.StageId, w.StageName
    ORDER BY w.StageId ASC;
  `;

  const [result, projRes] = await Promise.all([
    request.query(query),
    pool.request().query(`
      SELECT ProjectId AS id, ProjectCode AS projectCode, ProjectName AS projectName
      FROM ProjectMaster
      ORDER BY ProjectName ASC
    `)
  ]);
  const rows = result.recordset || [];
  const projectsList = (projRes.recordset || []).map((p) => ({
    id: String(p.id),
    projectCode: p.projectCode,
    projectName: p.projectName
  }));

  const items = rows.map(r => {
    const total = r.totalTasks || 0;
    const completed = r.completedTasks || 0;
    const estBid = Number(((r.estimatedHours || 0) / 8.0).toFixed(2));
    const tgtBid = Number(((r.targetHours || 0) / 8.0).toFixed(2));
    const actBid = Number(((r.actualHours || 0) / 8.0).toFixed(2));
    const remBid = Number((tgtBid - actBid).toFixed(2));

    return {
      stageId: r.stageId,
      department: r.stageName,
      stageName: r.stageName,
      totalTasks: total,
      unassigned: r.unassignedTasks || 0,
      assigned: r.assignedTasks || 0,
      inProgress: r.inProgressTasks || 0,
      review: r.reviewTasks || 0,
      rework: r.reworkTasks || 0,
      completed: completed,
      completionRate: total > 0 ? Number(((completed / total) * 100).toFixed(1)) : 0,
      estimatedHours: r.estimatedHours || 0,
      targetHours: r.targetHours || 0,
      actualHours: r.actualHours || 0,
      estimatedBid: estBid,
      targetBid: tgtBid,
      actualBid: actBid,
      remainingBid: remBid
    };
  });

  return {
    success: true,
    scope: scope.scopeLevel,
    authorizedDepartment: scope.departmentName,
    authorizedStageId: scope.stageId,
    projectsList,
    items
  };
}

/**
 * Phase 3 — Artist Workload Report
 */
async function getArtistWorkloadReport({ departmentId, searchQuery } = {}) {
  const pool = await sql.connect(config);
  const request = pool.request();

  const where = ['u.IsActive = 1', TRACKED_PRODUCTION_ROLE_WHERE];

  if (departmentId && departmentId !== 'all') {
    request.input('DepartmentId', sql.BigInt, parseInt(departmentId, 10));
    where.push('u.HomeDepartmentId = @DepartmentId');
  }

  if (searchQuery && searchQuery.trim() !== '') {
    request.input('SearchQuery', sql.NVarChar, `%${searchQuery.trim()}%`);
    where.push('(u.FullName LIKE @SearchQuery OR u.EmployeeCode LIKE @SearchQuery OR d.DepartmentName LIKE @SearchQuery)');
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const query = `
    WITH ArtistBase AS (
      SELECT
        u.UserId,
        u.FullName,
        u.EmployeeCode,
        u.Email,
        u.HomeDepartmentId,
        ISNULL(d.DepartmentName, 'Animation') AS DepartmentName
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      ${whereSql}
    ),
    ActiveAssignments AS (
      SELECT TaskID, UserID, ISNULL(TargetHours, 0) AS TargetHours
      FROM (
        SELECT TaskID, UserID, TargetHours,
               ROW_NUMBER() OVER(PARTITION BY TaskID ORDER BY AssignmentID DESC) as rn
        FROM TaskAssignment
      ) a WHERE rn = 1
    ),
    TaskBase AS (
      SELECT
        t.TaskID,
        ta.UserID,
        ${EFF_TASK_STATUS_AGG} AS StatusID,
        t.DueDate,
        ta.TargetHours,
        t.EstimatedHours,
        pm.ProjectId,
        pm.ProjectCode,
        pm.ProjectName,
        sm.ShotCode,
        seq.SequenceCode,
        rm.ReelName
      FROM TaskMaster t
      INNER JOIN ActiveAssignments ta ON t.TaskID = ta.TaskID
      LEFT JOIN (
        SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
        FROM TaskAssignment
        GROUP BY TaskID
      ) ta_agg ON t.TaskID = ta_agg.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    ),
    CurrentTaskStats AS (
      SELECT
        UserID,
        COUNT(DISTINCT TaskID) AS AssignedTaskCount,
        SUM(CASE WHEN StatusID != 4 THEN 1 ELSE 0 END) AS ActiveTaskCount,
        SUM(CASE WHEN StatusID = 1 THEN 1 ELSE 0 END) AS AssignedCount,
        SUM(CASE WHEN StatusID = 2 THEN 1 ELSE 0 END) AS InProgressCount,
        SUM(CASE WHEN StatusID = 3 THEN 1 ELSE 0 END) AS ReviewCount,
        SUM(CASE WHEN StatusID = 5 THEN 1 ELSE 0 END) AS ReworkCount,
        SUM(CASE WHEN StatusID = 4 THEN 1 ELSE 0 END) AS CompletedCount,
        SUM(CASE WHEN DueDate < GETDATE() AND StatusID != 4 THEN 1 ELSE 0 END) AS OverdueCount,
        SUM(TargetHours) AS TargetHours,
        SUM(EstimatedHours) AS EstimatedHours
      FROM TaskBase
      GROUP BY UserID
    ),
    ReviewStats AS (
      SELECT
        ta.UserID,
        COUNT(tr.ReviewID) AS ReviewSubmissions
      FROM TaskReview tr
      INNER JOIN ActiveAssignments ta ON tr.TaskID = ta.TaskID
      GROUP BY ta.UserID
    ),
    ReworkStats AS (
      SELECT
        rw.AssignedToUserID AS UserID,
        COUNT(rw.ReworkID) AS ReworkCount
      FROM TaskRework rw
      GROUP BY rw.AssignedToUserID
    ),
    TimeLogStats AS (
      SELECT
        tb.UserID,
        SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS ActualWorkedHours
      FROM TimeLog tl
      INNER JOIN TaskBase tb ON tl.TaskID = tb.TaskID
      GROUP BY tb.UserID
    ),
    ComplexityStats AS (
      SELECT
        tb.UserID,
        STRING_AGG(c.complexity, ',') AS taskComplexities
      FROM TaskBase tb
      CROSS APPLY (
        SELECT ${TASK_COMPLEXITY_TB_SQL} AS complexity
      ) c
      WHERE tb.StatusID != 4
      GROUP BY tb.UserID
    )
    SELECT
      a.UserId AS userId,
      a.UserId AS id,
      a.FullName AS fullName,
      a.EmployeeCode AS employeeCode,
      a.Email AS email,
      a.HomeDepartmentId AS departmentId,
      a.DepartmentName AS departmentName,
      ISNULL(c.AssignedTaskCount, 0) AS assignedTaskCount,
      ISNULL(c.ActiveTaskCount, 0) AS activeTaskCount,
      ISNULL(c.AssignedCount, 0) AS assignedCount,
      ISNULL(c.InProgressCount, 0) AS inProgressCount,
      ISNULL(c.ReviewCount, 0) AS reviewCount,
      ISNULL(c.ReworkCount, 0) AS reworkCount,
      ISNULL(c.CompletedCount, 0) AS completedCount,
      ISNULL(c.OverdueCount, 0) AS overdueCount,
      ISNULL(rev.ReviewSubmissions, 0) AS historicalReviewSubmissions,
      ISNULL(rew.ReworkCount, 0) AS historicalReworkCount,
      ISNULL(cs.taskComplexities, '') AS taskComplexities,
      ISNULL(c.TargetHours, 0) AS targetHours,
      ISNULL(c.EstimatedHours, 0) AS estimatedHours,
      ISNULL(tl.ActualWorkedHours, 0) AS actualHours
    FROM ArtistBase a
    LEFT JOIN CurrentTaskStats c ON a.UserId = c.UserID
    LEFT JOIN ReviewStats rev ON a.UserId = rev.UserID
    LEFT JOIN ReworkStats rew ON a.UserId = rew.UserID
    LEFT JOIN TimeLogStats tl ON a.UserId = tl.UserID
    LEFT JOIN ComplexityStats cs ON a.UserId = cs.UserID
    ORDER BY a.FullName ASC;
  `;

  const result = await request.query(query);
  const rows = result.recordset || [];

  const items = rows.map(r => {
    const targetHours = r.targetHours || 0;
    const actualHours = r.actualHours || 0;
    const remainingHours = Math.max(0, targetHours - actualHours);

    const tgtBid = Number((targetHours / 8.0).toFixed(2));
    const actBid = Number((actualHours / 8.0).toFixed(2));
    const remBid = Number((remainingHours / 8.0).toFixed(2));

    return {
      artist: {
        id: r.userId,
        userId: r.userId,
        fullName: r.fullName,
        employeeCode: r.employeeCode,
        email: r.email,
        departmentId: r.departmentId,
        departmentName: r.departmentName,
        isActive: true
      },
      taskCount: r.assignedTaskCount || 0,
      activeTaskCount: r.activeTaskCount || 0,
      assignedCount: r.assignedCount || 0,
      inProgressCount: r.inProgressCount || 0,
      reviewCount: r.reviewCount || 0,
      reworkCount: r.reworkCount || 0,
      completedCount: r.completedCount || 0,
      overdueCount: r.overdueCount || 0,
      reviewSubmissions: r.historicalReviewSubmissions || 0,
      historicalReworkCount: r.historicalReworkCount || 0,
      taskComplexities: r.taskComplexities || '',
      allocatedBids: tgtBid,
      targetBid: tgtBid,
      actualBid: actBid,
      remainingBid: remBid,
      estimatedHours: r.estimatedHours || 0,
      targetHours: targetHours,
      actualHours: actualHours
    };
  });

  return {
    success: true,
    scope: scope.scopeLevel,
    authorizedDepartment: scope.departmentName,
    authorizedStageId: scope.stageId,
    items
  };
}

/**
 * Phase 4 — Overdue Tasks Report
 */
async function getOverdueTasksReport({ projectId, stageId } = {}) {
  const pool = await sql.connect(config);
  const request = pool.request();

  const where = [
    't.IsActive = 1',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    't.DueDate IS NOT NULL',
    't.DueDate < GETDATE()',
    `((${EFF_TASK_STATUS_AGG}) IS NULL OR (${EFF_TASK_STATUS_AGG}) != 4)`
  ];

  if (projectId && projectId !== 'all') {
    request.input('ProjectId', sql.BigInt, parseInt(projectId, 10));
    where.push('pm.ProjectId = @ProjectId');
  }

  if (stageId && stageId !== 'all') {
    request.input('StageId', sql.BigInt, parseInt(stageId, 10));
    where.push('t.WorkflowStageID = @StageId');
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const query = `
    SELECT
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      t.TaskName AS taskName,
      pm.ProjectId AS projectId,
      pm.ProjectName AS projectName,
      s.ShotCode AS shotCode,
      wsm.StageName AS stageName,
      CASE
        WHEN ta_agg.TaskID IS NULL THEN 'Unassigned'
        ELSE ISNULL(st.StatusName, 'Assigned')
      END AS status,
      t.DueDate AS dueDate,
      ta_agg.assignedArtist AS assignedArtist,
      ta_agg.assignedArtistId AS assignedArtistId,
      t.EstimatedHours AS estimatedHours,
      (t.EstimatedHours / 8.0) AS estimatedBid,
      ta_agg.targetHours AS targetHours,
      (ta_agg.targetHours / 8.0) AS targetBid,
      ISNULL(tl.actualHours, 0) AS actualHours,
      (ISNULL(tl.actualHours, 0) / 8.0) AS actualBid,
      (ISNULL(ta_agg.targetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0 AS remainingBid
    FROM TaskMaster t
    INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
    LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
    LEFT JOIN (
      SELECT
        ta.TaskID,
        ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL},
        STRING_AGG(u.FullName, ', ') WITHIN GROUP (ORDER BY u.FullName) AS assignedArtist,
        MAX(ta.UserID) AS assignedArtistId,
        SUM(ta.TargetHours) AS targetHours
      FROM TaskAssignment ta
      JOIN UserMaster u ON ta.UserID = u.UserId
      GROUP BY ta.TaskID
    ) ta_agg ON t.TaskID = ta_agg.TaskID
    LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_AGG}) = st.StatusId
    LEFT JOIN (
      SELECT TaskID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualHours
      FROM TimeLog
      GROUP BY TaskID
    ) tl ON t.TaskID = tl.TaskID
    ${whereSql}
    ORDER BY t.DueDate ASC;
  `;

  const result = await request.query(query);
  const items = (result.recordset || []).map(r => ({
    ...r,
    estimatedBid: Number((r.estimatedBid || 0).toFixed(2)),
    targetBid: Number((r.targetBid || 0).toFixed(2)),
    actualBid: Number((r.actualBid || 0).toFixed(2)),
    remainingBid: Number((r.remainingBid || 0).toFixed(2))
  }));

  return {
    success: true,
    count: items.length,
    items
  };
}

/**
 * Studio Analytics Report (Consolidated Executive Intelligence Hub)
 */
async function getAnalyticsReport({ projectId, stageId, artistId, dateRange, startDate, endDate, complexity } = {}) {
  const pool = await sql.connect(config);

  let startD = null;
  let endD = null;

  if (dateRange && dateRange !== 'all') {
    const now = new Date();
    if (dateRange === 'today') {
      startD = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      endD = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    } else if (dateRange === 'this_week') {
      const day = now.getDay();
      const diff = now.getDate() - day + (day === 0 ? -6 : 1);
      startD = new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0);
      endD = new Date(now.getFullYear(), now.getMonth(), diff + 6, 23, 59, 59, 999);
    } else if (dateRange === 'this_month') {
      startD = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
      endD = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    } else if (dateRange === 'custom' && startDate && endDate) {
      startD = new Date(startDate + 'T00:00:00');
      endD = new Date(endDate + 'T23:59:59');
    }
  }

  const hasProjectFilter = projectId && projectId !== 'all';
  const hasStageFilter = stageId && stageId !== 'all';
  const hasArtistFilter = artistId && artistId !== 'all';
  const hasComplexityFilter = complexity && complexity !== 'all';
  const hasDateFilter = startD && endD && !isNaN(startD.getTime()) && !isNaN(endD.getTime());

  const createReq = () => {
    const r = pool.request();
    if (hasProjectFilter) r.input('ProjectId', sql.BigInt, projectId);
    if (hasStageFilter) r.input('StageId', sql.BigInt, parseInt(stageId, 10));
    if (hasArtistFilter) r.input('ArtistId', sql.BigInt, parseInt(artistId, 10));
    if (hasComplexityFilter) r.input('Complexity', sql.VarChar, complexity);
    if (hasDateFilter) {
      r.input('StartDate', sql.DateTime2, startD);
      r.input('EndDate', sql.DateTime2, endD);
    }
    return r;
  };

  // Dropdown Options
  const projectsRes = await pool.request().query(`
    SELECT ProjectId AS id, ProjectCode AS projectCode, ProjectName AS projectName
    FROM ProjectMaster
    ORDER BY ProjectName ASC
  `);

  const stagesRes = await pool.request().query(`
    SELECT StageId AS id, StageName AS stageName
    FROM WorkflowStageMaster
    ORDER BY StageId ASC
  `);

  const artistsRes = await pool.request().query(`
    SELECT u.UserId AS id, u.FullName AS fullName, u.EmployeeCode AS employeeCode, ISNULL(d.DepartmentName, 'Animation') AS departmentName
    FROM UserMaster u
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    WHERE u.IsActive = 1 AND ${TRACKED_PRODUCTION_ROLE_WHERE}
    ORDER BY u.FullName ASC
  `);

  const complexitiesRes = await pool.request().query(`
    SELECT DISTINCT ${TASK_COMPLEXITY_SM_SQL} AS complexity
    FROM TaskMaster t
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    WHERE (t.IsActive = 1 OR t.IsActive IS NULL)
      AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    ORDER BY complexity ASC
  `);

  // Where clause builders
  const tWhere = ['(t.IsActive = 1 OR t.IsActive IS NULL)', '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)', "ISNULL(t.WorkflowStatus, '') <> 'OMIT'"];
  if (hasProjectFilter) tWhere.push('pm.ProjectId = @ProjectId');
  if (hasStageFilter) tWhere.push('t.WorkflowStageID = @StageId');
  if (hasArtistFilter) tWhere.push('EXISTS (SELECT 1 FROM TaskAssignment ta_filter WHERE ta_filter.TaskID = t.TaskID AND ta_filter.UserID = @ArtistId)');
  if (hasDateFilter) tWhere.push('t.CreatedDate >= @StartDate AND t.CreatedDate <= @EndDate');
  if (hasComplexityFilter) {
    tWhere.push(`${TASK_COMPLEXITY_SM_SQL} = @Complexity`);
  }
  const tWhereSql = tWhere.length ? `WHERE ${tWhere.join(' AND ')}` : '';

  // 2. KPI Summary query
  const kpiReq = createReq();

  // Projects & Shots count starting from ProjectMaster for true studio scope
  const pScopeReq = createReq();
  const pScopeWhere = [];
  if (hasProjectFilter) pScopeWhere.push('p.ProjectId = @ProjectId');
  const pScopeWhereSql = pScopeWhere.length ? `WHERE ${pScopeWhere.join(' AND ')}` : '';

  const pScopeRes = await pScopeReq.query(`
    SELECT
      COUNT(DISTINCT p.ProjectId) AS totalProjects,
      COUNT(DISTINCT sm.ShotId) AS totalShots
    FROM ProjectMaster p
    LEFT JOIN ReelMaster r ON r.ProjectId = p.ProjectId
    LEFT JOIN SequenceMaster seq ON seq.ReelId = r.ReelId
    LEFT JOIN ShotMaster sm ON sm.SequenceId = seq.SequenceId
    ${pScopeWhereSql}
  `);

  const kpiRes = await kpiReq.query(`
    SELECT
      COUNT(DISTINCT t.TaskID) AS activeTasks,
      SUM(CASE WHEN (ta.AssignmentCount IS NULL OR ta.AssignmentCount = 0) AND ISNULL(t.StatusID, 1) != 4 THEN 1 ELSE 0 END) AS unassignedTasks,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 1 THEN 1 ELSE 0 END) AS assignedTasks,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 2 THEN 1 ELSE 0 END) AS inProgressTasks,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 3 THEN 1 ELSE 0 END) AS reviewTasks,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completedTasks,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 5 THEN 1 ELSE 0 END) AS reworkTasks,
      SUM(CASE WHEN t.DueDate IS NOT NULL AND t.DueDate < GETDATE() AND ((${EFF_TASK_STATUS_TA}) IS NULL OR (${EFF_TASK_STATUS_TA}) != 4) THEN 1 ELSE 0 END) AS overdueTasks,
      COALESCE(SUM(t.EstimatedHours), 0) AS totalEstimatedHours,
      COALESCE(SUM(ta.TargetHours), 0) AS totalTargetHours,
      COALESCE(SUM(tl.actualWorkedHours), 0) AS totalActualHours
    FROM TaskMaster t
    LEFT JOIN (
      SELECT
        TaskID,
        SUM(TargetHours) AS TargetHours,
        ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta ON t.TaskID = ta.TaskID
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN (
      SELECT TaskID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualWorkedHours
      FROM TimeLog
      GROUP BY TaskID
    ) tl ON t.TaskID = tl.TaskID
    ${tWhereSql}
  `);

  // 3. Department Workload
  const deptReq = createReq();
  const deptRes = await deptReq.query(`
    SELECT
      w.StageId AS stageId,
      w.StageName AS stageName,
      COUNT(t.TaskID) AS totalTasks,
      SUM(CASE WHEN (ta.AssignmentCount IS NULL OR ta.AssignmentCount = 0) AND ISNULL(t.StatusID, 1) != 4 THEN 1 ELSE 0 END) AS unassigned,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 1 THEN 1 ELSE 0 END) AS assigned,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 2 THEN 1 ELSE 0 END) AS inProgress,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 3 THEN 1 ELSE 0 END) AS review,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 5 THEN 1 ELSE 0 END) AS rework,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completed
    FROM WorkflowStageMaster w
    LEFT JOIN TaskMaster t ON t.WorkflowStageID = w.StageId AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta ON t.TaskID = ta.TaskID
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    ${tWhereSql}
    GROUP BY w.StageId, w.StageName
    ORDER BY w.StageId ASC
  `);

  // 4. Project Progress & Bid vs Actual
  const projReq = createReq();
  const projWhere = [];
  if (hasProjectFilter) projWhere.push('p.ProjectId = @ProjectId');
  const projWhereSql = projWhere.length ? `WHERE ${projWhere.join(' AND ')}` : '';

  const projRes = await projReq.query(`
    SELECT
      p.ProjectId AS projectId,
      p.ProjectCode AS projectCode,
      p.ProjectName AS projectName,
      COUNT(t.TaskID) AS totalTasks,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completedTasks,
      COALESCE(SUM(t.EstimatedHours), 0) AS estimatedHours,
      COALESCE(SUM(ta.TargetHours), 0) AS targetHours,
      COALESCE(SUM(tl.actualWorkedHours), 0) AS actualHours
    FROM ProjectMaster p
    LEFT JOIN ReelMaster r ON r.ProjectId = p.ProjectId
    LEFT JOIN SequenceMaster seq ON seq.ReelId = r.ReelId
    LEFT JOIN ShotMaster sm ON sm.SequenceId = seq.SequenceId
    LEFT JOIN TaskMaster t ON t.ShotID = sm.ShotId AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      ${hasStageFilter ? 'AND t.WorkflowStageID = @StageId' : ''}
      ${hasDateFilter ? 'AND t.CreatedDate >= @StartDate AND t.CreatedDate <= @EndDate' : ''}
      ${hasArtistFilter ? 'AND EXISTS (SELECT 1 FROM TaskAssignment ta_f WHERE ta_f.TaskID = t.TaskID AND ta_f.UserID = @ArtistId)' : ''}
    LEFT JOIN (
      SELECT TaskID, SUM(TargetHours) AS TargetHours, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta ON t.TaskID = ta.TaskID
    LEFT JOIN (
      SELECT TaskID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualWorkedHours
      FROM TimeLog
      GROUP BY TaskID
    ) tl ON t.TaskID = tl.TaskID
    ${projWhereSql}
    GROUP BY p.ProjectId, p.ProjectCode, p.ProjectName
    ORDER BY p.ProjectName ASC
  `);

  // 5. Artist Workload
  const artistReq = createReq();
  const artistRes = await artistReq.query(`
    WITH ActiveAssignments AS (
      SELECT TaskID, UserID, ISNULL(TargetHours, 0) AS TargetHours
      FROM (
        SELECT TaskID, UserID, TargetHours,
               ROW_NUMBER() OVER(PARTITION BY TaskID ORDER BY AssignmentID DESC) as rn
        FROM TaskAssignment
      ) a WHERE rn = 1
    ),
    TaskBase AS (
      SELECT
        t.TaskID,
        ta.UserID,
        ${EFF_TASK_STATUS_AGG} AS StatusID,
        t.DueDate,
        ta.TargetHours,
        t.EstimatedHours,
        pm.ProjectId,
        pm.ProjectCode,
        pm.ProjectName,
        sm.ShotCode,
        seq.SequenceCode,
        rm.ReelName,
        t.WorkflowStageID
      FROM TaskMaster t
      INNER JOIN ActiveAssignments ta ON t.TaskID = ta.TaskID
      LEFT JOIN (
        SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
        FROM TaskAssignment
        GROUP BY TaskID
      ) ta_agg ON t.TaskID = ta_agg.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ${hasStageFilter ? 'AND t.WorkflowStageID = @StageId' : ''}
        ${hasDateFilter ? 'AND t.CreatedDate >= @StartDate AND t.CreatedDate <= @EndDate' : ''}
        ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
    ),
    CurrentTaskStats AS (
      SELECT
        UserID,
        COUNT(DISTINCT TaskID) AS AssignedTaskCount,
        SUM(CASE WHEN StatusID != 4 THEN 1 ELSE 0 END) AS ActiveTaskCount,
        SUM(CASE WHEN StatusID = 1 THEN 1 ELSE 0 END) AS AssignedCount,
        SUM(CASE WHEN StatusID = 2 THEN 1 ELSE 0 END) AS InProgressCount,
        SUM(CASE WHEN StatusID = 3 THEN 1 ELSE 0 END) AS ReviewCount,
        SUM(CASE WHEN StatusID = 5 THEN 1 ELSE 0 END) AS ReworkCount,
        SUM(CASE WHEN StatusID = 4 THEN 1 ELSE 0 END) AS CompletedCount,
        SUM(CASE WHEN DueDate < GETDATE() AND StatusID != 4 THEN 1 ELSE 0 END) AS OverdueCount,
        SUM(TargetHours) AS TargetHours
      FROM TaskBase
      GROUP BY UserID
    ),
    TimeLogStats AS (
      SELECT
        tb.UserID,
        SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS ActualWorkedHours
      FROM TimeLog tl
      INNER JOIN TaskBase tb ON tl.TaskID = tb.TaskID
      GROUP BY tb.UserID
    ),
    ReviewStats AS (
      SELECT
        ta.UserID,
        COUNT(tr.ReviewID) AS ReviewSubmissions
      FROM TaskReview tr
      INNER JOIN ActiveAssignments ta ON tr.TaskID = ta.TaskID
      GROUP BY ta.UserID
    ),
    ReworkStats AS (
      SELECT
        rw.AssignedToUserID AS UserID,
        COUNT(rw.ReworkID) AS ReworkCount
      FROM TaskRework rw
      GROUP BY rw.AssignedToUserID
    ),
    ComplexityStats AS (
      SELECT
        tb.UserID,
        STRING_AGG(c.complexity, ',') AS taskComplexities
      FROM TaskBase tb
      CROSS APPLY (
        SELECT ${TASK_COMPLEXITY_TB_SQL} AS complexity
      ) c
      WHERE tb.StatusID != 4
      GROUP BY tb.UserID
    )
    SELECT
      u.UserId AS artistId,
      u.FullName AS artistName,
      u.EmployeeCode AS employeeCode,
      ISNULL(d.DepartmentName, 'Animation') AS department,
      ISNULL(c.AssignedTaskCount, 0) AS totalAssignedTasks,
      ISNULL(c.ActiveTaskCount, 0) AS activeTasks,
      ISNULL(c.AssignedCount, 0) AS assigned,
      ISNULL(c.InProgressCount, 0) AS inProgress,
      ISNULL(c.ReviewCount, 0) AS review,
      ISNULL(c.ReworkCount, 0) AS rework,
      ISNULL(c.CompletedCount, 0) AS completed,
      ISNULL(c.OverdueCount, 0) AS overdue,
      ISNULL(c.TargetHours, 0) AS targetHours,
      ISNULL(tl.ActualWorkedHours, 0) AS actualHours,
      ISNULL(rev.ReviewSubmissions, 0) AS historicalReviewSubmissions,
      ISNULL(rew.ReworkCount, 0) AS historicalReworkCount,
      ISNULL(cs.taskComplexities, '') AS taskComplexities
    FROM UserMaster u
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    LEFT JOIN CurrentTaskStats c ON u.UserId = c.UserID
    LEFT JOIN TimeLogStats tl ON u.UserId = tl.UserID
    LEFT JOIN ReviewStats rev ON u.UserId = rev.UserID
    LEFT JOIN ReworkStats rew ON u.UserId = rew.UserID
    LEFT JOIN ComplexityStats cs ON u.UserId = cs.UserID
    WHERE u.IsActive = 1 AND ${TRACKED_PRODUCTION_ROLE_WHERE}
    ${hasArtistFilter ? 'AND u.UserId = @ArtistId' : ''}
    ORDER BY ISNULL(c.TargetHours, 0) DESC
  `);

  // 6. Production Trend (TimeLog by WorkDate)
  const trendReq = createReq();
  const trendWhere = ['tl.WorkDate IS NOT NULL'];
  if (hasProjectFilter) trendWhere.push('pm.ProjectId = @ProjectId');
  if (hasStageFilter) trendWhere.push('t.WorkflowStageID = @StageId');
  if (hasArtistFilter) trendWhere.push('(tl.UserID = @ArtistId OR EXISTS (SELECT 1 FROM TaskAssignment ta_tr WHERE ta_tr.TaskID = t.TaskID AND ta_tr.UserID = @ArtistId))');
  if (hasDateFilter) trendWhere.push('tl.WorkDate >= @StartDate AND tl.WorkDate <= @EndDate');
  const trendWhereSql = `WHERE ${trendWhere.join(' AND ')}`;

  const trendRes = await trendReq.query(`
    SELECT
      CONVERT(VARCHAR(10), tl.WorkDate, 120) AS workDate,
      SUM(
        CASE
          WHEN tl.EndTime IS NOT NULL THEN tl.HoursWorked
          ELSE DATEDIFF(SECOND, tl.StartTime, GETDATE()) / 3600.0
        END
      ) / 8.0 AS actualWorkedBid
    FROM TimeLog tl
    INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    ${trendWhereSql}
    GROUP BY CONVERT(VARCHAR(10), tl.WorkDate, 120)
    ORDER BY workDate ASC
  `);

  // 7. Review & Rework Analytics
  const reviewReq = createReq();
  const reviewWhere = ['1=1'];
  if (hasProjectFilter) reviewWhere.push('pm.ProjectId = @ProjectId');
  if (hasStageFilter) reviewWhere.push('t.WorkflowStageID = @StageId');
  if (hasArtistFilter) reviewWhere.push('EXISTS (SELECT 1 FROM TaskAssignment ta_rev WHERE ta_rev.TaskID = t.TaskID AND ta_rev.UserID = @ArtistId)');
  if (hasDateFilter) reviewWhere.push('tr.ReviewDate >= @StartDate AND tr.ReviewDate <= @EndDate');

  const reviewRes = await reviewReq.query(`
    SELECT
      SUM(CASE WHEN tr.ReviewStatus = 'Submitted' THEN 1 ELSE 0 END) AS submittedCount,
      SUM(CASE WHEN tr.ReviewStatus = 'Approved' THEN 1 ELSE 0 END) AS approvedCount,
      SUM(CASE WHEN tr.ReviewStatus = 'Rework' THEN 1 ELSE 0 END) AS reworkCount
    FROM TaskReview tr
    INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID AND (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    WHERE ${reviewWhere.join(' AND ')}
  `);

  // 8. Overdue Breakdown by Project and Stage
  const overdueReq = createReq();
  const overdueWhere = [
    't.IsActive = 1',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    't.DueDate IS NOT NULL',
    't.DueDate < GETDATE()',
    `((${EFF_TASK_STATUS_STAT}) IS NULL OR (${EFF_TASK_STATUS_STAT}) != 4)`
  ];
  if (hasProjectFilter) overdueWhere.push('pm.ProjectId = @ProjectId');
  if (hasStageFilter) overdueWhere.push('t.WorkflowStageID = @StageId');
  if (hasArtistFilter) overdueWhere.push('EXISTS (SELECT 1 FROM TaskAssignment ta_ov WHERE ta_ov.TaskID = t.TaskID AND ta_ov.UserID = @ArtistId)');
  if (hasDateFilter) overdueWhere.push('t.CreatedDate >= @StartDate AND t.CreatedDate <= @EndDate');

  const overdueProjRes = await overdueReq.query(`
    SELECT pm.ProjectCode AS projectCode, pm.ProjectName AS name, COUNT(t.TaskID) AS count
    FROM TaskMaster t
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta_status ON t.TaskID = ta_status.TaskID
    INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
    LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    WHERE ${overdueWhere.join(' AND ')}
    GROUP BY pm.ProjectCode, pm.ProjectName
    ORDER BY count DESC
  `);

  const overdueStageRes = await overdueReq.query(`
    SELECT wsm.StageName AS name, COUNT(t.TaskID) AS count
    FROM TaskMaster t
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta_status ON t.TaskID = ta_status.TaskID
    LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
    LEFT JOIN ShotMaster s ON t.ShotID = s.ShotId
    LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    WHERE ${overdueWhere.join(' AND ')}
    GROUP BY wsm.StageName
    ORDER BY count DESC
  `);

  // 9. Attention Required Table
  const attReq = createReq();
  const attRes = await attReq.query(`
    SELECT TOP 15
      t.TaskID AS taskId,
      t.TaskCode AS taskCode,
      t.TaskName AS taskName,
      pm.ProjectId AS projectId,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      u.UserId AS artistId,
      u.FullName AS artistName,
      st.StatusId AS statusId,
      ISNULL(st.StatusName, 'Unassigned') AS statusName,
      prm.PriorityName AS priority,
      t.DueDate AS dueDate,
      (ISNULL(ta.TargetHours, t.EstimatedHours) - ISNULL(tl.actualWorkedHours, 0)) / 8.0 AS remainingBid,
      CASE
        WHEN t.DueDate < GETDATE() AND ((${EFF_TASK_STATUS_STAT}) IS NULL OR (${EFF_TASK_STATUS_STAT}) != 4) THEN 'Overdue'
        WHEN (${EFF_TASK_STATUS_STAT}) = 5 THEN 'In Rework'
        WHEN (${EFF_TASK_STATUS_STAT}) = 3 THEN 'Pending Review'
        WHEN ta.AssignmentID IS NULL THEN 'Unassigned'
        ELSE 'Needs Attention'
      END AS issueReason
    FROM TaskMaster t
    INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
    LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN (
      SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta_status ON t.TaskID = ta_status.TaskID
    LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_STAT}) = st.StatusId
    LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
    LEFT JOIN TaskAssignment ta ON t.TaskID = ta.TaskID
    LEFT JOIN UserMaster u ON ta.UserID = u.UserId
    LEFT JOIN (
      SELECT TaskID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualWorkedHours
      FROM TimeLog
      GROUP BY TaskID
    ) tl ON t.TaskID = tl.TaskID
    WHERE t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      AND (
        (t.DueDate IS NOT NULL AND t.DueDate < GETDATE() AND ((${EFF_TASK_STATUS_STAT}) IS NULL OR (${EFF_TASK_STATUS_STAT}) != 4))
        OR (${EFF_TASK_STATUS_STAT}) = 5
        OR (${EFF_TASK_STATUS_STAT}) = 3
        OR ta.AssignmentID IS NULL
      )
    ${hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : ''}
    ${hasStageFilter ? 'AND t.WorkflowStageID = @StageId' : ''}
    ${hasArtistFilter ? 'AND ta.UserID = @ArtistId' : ''}
    ${hasDateFilter ? 'AND t.CreatedDate >= @StartDate AND t.CreatedDate <= @EndDate' : ''}
    ORDER BY
      CASE
        WHEN t.DueDate < GETDATE() AND ((${EFF_TASK_STATUS_STAT}) IS NULL OR (${EFF_TASK_STATUS_STAT}) != 4) THEN 1
        WHEN (${EFF_TASK_STATUS_STAT}) = 5 THEN 2
        WHEN (${EFF_TASK_STATUS_STAT}) = 3 THEN 3
        WHEN ta.AssignmentID IS NULL THEN 4
        ELSE 5
      END ASC,
      t.DueDate ASC,
      t.TaskID DESC
  `);

  // 10. Complexity Analytics
  const compReq = createReq();
  const compRes = await compReq.query(`
    SELECT
      c.complexity,
      COUNT(t.TaskID) AS taskVolume,
      SUM(CASE WHEN t.DueDate < GETDATE() AND ((${EFF_TASK_STATUS_TA}) IS NULL OR (${EFF_TASK_STATUS_TA}) != 4) THEN 1 ELSE 0 END) AS overdueCount,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 4 THEN 1 ELSE 0 END) AS completedCount,
      SUM(CASE WHEN (${EFF_TASK_STATUS_TA}) = 5 THEN 1 ELSE 0 END) AS reworkCount,
      COALESCE(SUM(tl.actualWorkedHours), 0) AS actualHours,
      COALESCE(SUM(t.EstimatedHours), 0) AS estimatedHours
    FROM TaskMaster t
    LEFT JOIN (
      SELECT TaskID, SUM(TargetHours) AS TargetHours, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
      FROM TaskAssignment
      GROUP BY TaskID
    ) ta ON t.TaskID = ta.TaskID
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    CROSS APPLY (
      SELECT ${TASK_COMPLEXITY_SM_SQL} AS complexity
    ) c
    LEFT JOIN (
      SELECT TaskID, SUM(
        CASE
          WHEN EndTime IS NOT NULL THEN HoursWorked
          ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
        END
      ) AS actualWorkedHours
      FROM TimeLog
      GROUP BY TaskID
    ) tl ON t.TaskID = tl.TaskID
    ${tWhereSql}
    GROUP BY c.complexity
  `);

  // 11. Dedicated Working vs Break vs Idle Hours (respects WorkDate, Project, Stage, Artist filters)
  const wsTableExists = await hasWorkStatusTable(pool);
  const tlHoursWhere = [];
  if (hasProjectFilter) tlHoursWhere.push('pm.ProjectId = @ProjectId');
  if (hasStageFilter) tlHoursWhere.push('t.WorkflowStageID = @StageId');
  if (hasArtistFilter) tlHoursWhere.push('tl.UserID = @ArtistId');
  if (hasDateFilter) tlHoursWhere.push('tl.WorkDate >= CAST(@StartDate AS DATE) AND tl.WorkDate <= CAST(@EndDate AS DATE)');
  const tlHoursWhereSql = tlHoursWhere.length ? `WHERE ${tlHoursWhere.join(' AND ')}` : '';

  const tlTimeBreakdownRes = await createReq().query(`
    SELECT
      u.UserId AS artistId,
      ISNULL(d.DepartmentName, 'Unassigned') AS departmentName,
      SUM(
        CASE
          WHEN tl.EndTime IS NOT NULL THEN ISNULL(tl.HoursWorked, 0)
          ELSE CASE WHEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) / 3600.0 ELSE 0 END
        END
      ) AS workingHours
    FROM TimeLog tl
    INNER JOIN UserMaster u ON tl.UserID = u.UserId
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    LEFT JOIN TaskMaster t ON tl.TaskID = t.TaskID
    LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    ${tlHoursWhereSql}${tlHoursWhereSql ? ' AND' : 'WHERE'} ${TRACKED_PRODUCTION_ROLE_WHERE}
    GROUP BY u.UserId, d.DepartmentName
  `);

  let wsArtistRows = [];
  let wsDeptRows = [];
  let wsProjRows = [];
  let wsSummaryRow = { totalBreakHours: 0, totalIdleHours: 0, unassociatedBreakHours: 0, unassociatedIdleHours: 0 };

  if (wsTableExists) {
    const durExpr = WS_DURATION_SEC_SQL('ws');
    const wsWhere = [TRACKED_PRODUCTION_ROLE_WHERE];
    if (hasProjectFilter) wsWhere.push('ws.RelatedProjectID = @ProjectId');
    if (hasArtistFilter) wsWhere.push('ws.UserID = @ArtistId');
    if (hasDateFilter) wsWhere.push('ws.WorkDate >= CAST(@StartDate AS DATE) AND ws.WorkDate <= CAST(@EndDate AS DATE)');
    if (hasStageFilter) {
      wsWhere.push(`(
        (ws.RelatedTaskID IS NOT NULL AND wt.WorkflowStageID = @StageId)
        OR (ws.RelatedTaskID IS NULL AND EXISTS (
          SELECT 1 FROM WorkflowStageMaster wsm
          WHERE wsm.StageId = @StageId
            AND (
              ISNULL(d.DepartmentName, '') LIKE '%' + wsm.StageName + '%'
              OR (wsm.StageName = 'Comp' AND ISNULL(d.DepartmentName, '') LIKE 'Compositing%')
            )
        ))
      )`);
    }
    const wsWhereSql = `WHERE ${wsWhere.join(' AND ')}`;
    const wsJoins = `
      FROM ArtistWorkStatusLog ws
      INNER JOIN UserMaster u ON ws.UserID = u.UserId
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON COALESCE(ws.DepartmentID, u.HomeDepartmentId) = d.DepartmentId
      LEFT JOIN TaskMaster wt ON ws.RelatedTaskID = wt.TaskID
    `;

    const [wsByArtist, wsByDept, wsByProj, wsTotal] = await Promise.all([
      createReq().query(`
        SELECT
          ws.UserID AS artistId,
          SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0 AS breakHours,
          SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0 AS idleHours
        ${wsJoins}
        ${wsWhereSql}
        GROUP BY ws.UserID
      `),
      createReq().query(`
        SELECT
          ISNULL(d.DepartmentName, 'Unassigned') AS departmentName,
          SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0 AS breakHours,
          SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0 AS idleHours
        ${wsJoins}
        ${wsWhereSql}
        GROUP BY ISNULL(d.DepartmentName, 'Unassigned')
      `),
      createReq().query(`
        SELECT
          ws.RelatedProjectID AS projectId,
          SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0 AS breakHours,
          SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0 AS idleHours
        ${wsJoins}
        ${wsWhereSql} AND ws.RelatedProjectID IS NOT NULL
        GROUP BY ws.RelatedProjectID
      `),
      createReq().query(`
        SELECT
          ISNULL(SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0, 0) AS totalBreakHours,
          ISNULL(SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0, 0) AS totalIdleHours,
          ISNULL(SUM(CASE WHEN ws.RelatedProjectID IS NULL AND ws.StatusType = 'BREAK' THEN ${durExpr} ELSE 0 END) / 3600.0, 0) AS unassociatedBreakHours,
          ISNULL(SUM(CASE WHEN ws.RelatedProjectID IS NULL AND ws.StatusType = 'IDLE' THEN ${durExpr} ELSE 0 END) / 3600.0, 0) AS unassociatedIdleHours
        ${wsJoins}
        ${wsWhereSql}
      `)
    ]);

    wsArtistRows = wsByArtist.recordset || [];
    wsDeptRows = wsByDept.recordset || [];
    wsProjRows = wsByProj.recordset || [];
    wsSummaryRow = wsTotal.recordset?.[0] || wsSummaryRow;
  }

  const workingByArtistMap = new Map();
  const deptBreakdownMap = new Map();
  let totalWorkingHours = 0;

  (tlTimeBreakdownRes.recordset || []).forEach(row => {
    const hrs = Number(Number(row.workingHours || 0).toFixed(2));
    totalWorkingHours += hrs;
    workingByArtistMap.set(Number(row.artistId), (workingByArtistMap.get(Number(row.artistId)) || 0) + hrs);

    const deptKey = row.departmentName || 'Unassigned';
    if (!deptBreakdownMap.has(deptKey)) {
      deptBreakdownMap.set(deptKey, { departmentName: deptKey, workingHours: 0, breakHours: 0, idleHours: 0 });
    }
    deptBreakdownMap.get(deptKey).workingHours = Number((deptBreakdownMap.get(deptKey).workingHours + hrs).toFixed(2));
  });

  const wsByArtistMap = new Map();
  wsArtistRows.forEach(row => {
    wsByArtistMap.set(Number(row.artistId), {
      breakHours: Number(Number(row.breakHours || 0).toFixed(2)),
      idleHours: Number(Number(row.idleHours || 0).toFixed(2))
    });
  });

  wsDeptRows.forEach(row => {
    const deptKey = row.departmentName || 'Unassigned';
    if (!deptBreakdownMap.has(deptKey)) {
      deptBreakdownMap.set(deptKey, { departmentName: deptKey, workingHours: 0, breakHours: 0, idleHours: 0 });
    }
    deptBreakdownMap.get(deptKey).breakHours = Number(Number(row.breakHours || 0).toFixed(2));
    deptBreakdownMap.get(deptKey).idleHours = Number(Number(row.idleHours || 0).toFixed(2));
  });

  const wsByProjMap = new Map();
  wsProjRows.forEach(row => {
    wsByProjMap.set(Number(row.projectId), {
      breakHours: Number(Number(row.breakHours || 0).toFixed(2)),
      idleHours: Number(Number(row.idleHours || 0).toFixed(2))
    });
  });

  const departmentBreakIdle = Array.from(deptBreakdownMap.values()).sort((a, b) => a.departmentName.localeCompare(b.departmentName));

  // Format Results
  const kpiRow = kpiRes.recordset?.[0] || {};
  const totalEstBid = Number(((kpiRow.totalEstimatedHours || 0) / 8.0).toFixed(2));
  const totalTgtBid = Number(((kpiRow.totalTargetHours || 0) / 8.0).toFixed(2));
  const totalActBid = Number(((kpiRow.totalActualHours || 0) / 8.0).toFixed(2));
  const totalRemBid = Number((totalTgtBid - totalActBid).toFixed(2));

  const pScopeRow = pScopeRes.recordset?.[0] || {};
  const kpis = {
    activeProjects: pScopeRow.totalProjects || 0,
    totalShots: pScopeRow.totalShots || 0,
    activeTasks: kpiRow.activeTasks || 0,
    activeArtists: (artistsRes.recordset || []).length || 0,
    estimatedBid: totalEstBid,
    allocatedTargetBid: totalTgtBid,
    actualBid: totalActBid,
    remainingBid: totalRemBid,
    unassignedTasks: kpiRow.unassignedTasks || 0,
    assignedTasks: kpiRow.assignedTasks || 0,
    inProgressTasks: kpiRow.inProgressTasks || 0,
    reviewTasks: kpiRow.reviewTasks || 0,
    reworkTasks: kpiRow.reworkTasks || 0,
    completedTasks: kpiRow.completedTasks || 0,
    overdueTasks: kpiRow.overdueTasks || 0,
    totalWorkingHours: Number(totalWorkingHours.toFixed(2)),
    totalBreakHours: Number(Number(wsSummaryRow.totalBreakHours || 0).toFixed(2)),
    totalIdleHours: Number(Number(wsSummaryRow.totalIdleHours || 0).toFixed(2)),
    unassociatedBreakHours: Number(Number(wsSummaryRow.unassociatedBreakHours || 0).toFixed(2)),
    unassociatedIdleHours: Number(Number(wsSummaryRow.unassociatedIdleHours || 0).toFixed(2))
  };

  const taskStatusDistribution = [
    { name: 'Unassigned', count: kpis.unassignedTasks, statusId: null, fill: '#6b7280' },
    { name: 'Assigned', count: kpis.assignedTasks, statusId: 1, fill: '#3b82f6' },
    { name: 'In Progress', count: kpis.inProgressTasks, statusId: 2, fill: '#06b6d4' },
    { name: 'Review', count: kpis.reviewTasks, statusId: 3, fill: '#eab308' },
    { name: 'Rework', count: kpis.reworkTasks, statusId: 5, fill: '#ef4444' },
    { name: 'Completed', count: kpis.completedTasks, statusId: 4, fill: '#22c55e' }
  ];

  const targetDepts = [
    { stageId: 1, name: 'Roto' },
    { stageId: 2, name: 'Paint' },
    { stageId: 3, name: 'Comp' },
    { stageId: 4, name: 'CG' }
  ];

  const deptMap = new Map();
  (deptRes.recordset || []).forEach(d => {
    if (d.stageId) deptMap.set(Number(d.stageId), d);
  });

  const departmentWorkload = targetDepts.map(td => {
    const found = deptMap.get(td.stageId);
    return {
      stageId: td.stageId,
      stageName: td.name,
      unassigned: found ? (found.unassigned || 0) : 0,
      assigned: found ? (found.assigned || 0) : 0,
      inProgress: found ? (found.inProgress || 0) : 0,
      review: found ? (found.review || 0) : 0,
      rework: found ? (found.rework || 0) : 0,
      completed: found ? (found.completed || 0) : 0,
      totalTasks: found ? (found.totalTasks || 0) : 0
    };
  });

  const projectProgress = (projRes.recordset || []).map(p => {
    const total = p.totalTasks || 0;
    const done = p.completedTasks || 0;
    const compRate = total > 0 ? Number(((done / total) * 100).toFixed(1)) : 0;
    const wsProj = wsByProjMap.get(Number(p.projectId)) || { breakHours: 0, idleHours: 0 };
    return {
      projectId: p.projectId,
      projectCode: p.projectCode,
      projectName: p.projectName,
      totalTasks: total,
      completedTasks: done,
      completionRate: compRate,
      breakHours: wsProj.breakHours,
      idleHours: wsProj.idleHours
    };
  });

  const bidVsActual = (projRes.recordset || []).map(p => {
    const estBid = Number(((p.estimatedHours || 0) / 8.0).toFixed(2));
    const tgtBid = Number(((p.targetHours || 0) / 8.0).toFixed(2));
    const actBid = Number(((p.actualHours || 0) / 8.0).toFixed(2));
    const remBid = Number((tgtBid - actBid).toFixed(2));
    return {
      projectId: p.projectId,
      projectCode: p.projectCode,
      projectName: p.projectName,
      estimatedBid: estBid,
      targetBid: tgtBid,
      actualBid: actBid,
      remainingBid: remBid
    };
  });

  const artistRows = (artistRes.recordset || []).map(a => {
    const targetHours = a.targetHours || 0;
    const actualHours = a.actualHours || 0;
    const remainingHours = Math.max(0, targetHours - actualHours);

    const tgtBid = Number((targetHours / 8.0).toFixed(2));
    const actBid = Number((actualHours / 8.0).toFixed(2));
    const remBid = Number((remainingHours / 8.0).toFixed(2));
    const artistWs = wsByArtistMap.get(Number(a.artistId)) || { breakHours: 0, idleHours: 0 };
    const workingHrs = Number((workingByArtistMap.get(Number(a.artistId)) ?? actualHours ?? 0).toFixed(2));
    return {
      artistId: a.artistId,
      artistName: a.artistName,
      employeeCode: a.employeeCode,
      department: a.department,
      activeTasks: a.activeTasks || 0,
      totalAssignedTasks: a.totalAssignedTasks || 0,
      targetBid: tgtBid,
      actualBid: actBid,
      remainingBid: remBid,
      workingHours: workingHrs,
      breakHours: artistWs.breakHours,
      idleHours: artistWs.idleHours,
      assigned: a.assigned || 0,
      inProgress: a.inProgress || 0,
      review: a.review || 0,
      rework: a.rework || 0,
      completed: a.completed || 0,
      overdue: a.overdue || 0,
      reviewSubmissions: a.historicalReviewSubmissions || 0,
      historicalReworkCount: a.historicalReworkCount || 0,
      taskComplexities: a.taskComplexities || ''
    };
  });

  const productionTrend = (trendRes.recordset || []).map(t => ({
    workDate: t.workDate,
    actualBid: Number((t.actualWorkedBid || 0).toFixed(2))
  }));

  const revRow = reviewRes.recordset?.[0] || {};
  const reviewAnalytics = {
    outcomes: [
      { name: 'Submitted', count: revRow.submittedCount || 0, fill: '#eab308' },
      { name: 'Approved', count: revRow.approvedCount || 0, fill: '#22c55e' },
      { name: 'Rework', count: revRow.reworkCount || 0, fill: '#ef4444' }
    ],
    reviewQueueCount: kpis.reviewTasks,
    reworkQueueCount: kpis.reworkTasks
  };

  const overdueAnalytics = {
    totalOverdue: kpis.overdueTasks,
    byProject: (overdueProjRes.recordset || []).map(r => ({ name: r.projectCode || r.name, count: r.count })),
    byStage: (overdueStageRes.recordset || []).map(r => ({ name: r.name || 'Unknown', count: r.count }))
  };

  const attentionRequired = (attRes.recordset || []).map(r => ({
    taskId: r.taskId,
    taskCode: r.taskCode,
    taskName: r.taskName,
    projectId: r.projectId,
    projectCode: r.projectCode,
    projectName: r.projectName,
    artistId: r.artistId,
    artistName: r.artistName || 'Unassigned',
    status: r.statusName,
    statusId: r.statusId,
    priority: r.priority || 'Normal',
    dueDate: r.dueDate,
    remainingBid: Number((r.remainingBid || 0).toFixed(2)),
    issueReason: r.issueReason
  }));

  return {
    success: true,
    filter: {
      projectId: projectId || 'all',
      stageId: stageId || 'all',
      artistId: artistId || 'all',
      dateRange: dateRange || 'all',
      startDate: startDate || null,
      endDate: endDate || null
    },
    options: {
      projects: projectsRes.recordset || [],
      stages: stagesRes.recordset || [],
      artists: artistsRes.recordset || [],
      complexities: (complexitiesRes.recordset || []).map(r => r.complexity)
    },
    kpis,
    taskStatusDistribution,
    departmentWorkload,
    departmentBreakIdle,
    projectProgress,
    bidVsActual,
    artistWorkload: {
      chartData: artistRows.map(a => ({ artistId: a.artistId, artistName: a.artistName, targetBid: a.targetBid, actualBid: a.actualBid })),
      tableData: artistRows
    },
    productionTrend,
    reviewAnalytics,
    overdueAnalytics,
    attentionRequired,
    complexityAnalytics: compRes.recordset || []
  };
}

async function getClientWorkflowReport({ projectId, stageId, clientId, dateRange, startDate, endDate } = {}) {
  const pool = await sql.connect(config);
  const summary = await getClientWorkflowSummary(pool, { projectId, stageId, clientId, dateRange, startDate, endDate });
  return {
    success: true,
    ...summary
  };
}

module.exports = {
  getDashboardData,
  getDashboardArtistShots,
  getClientWorkflowReport,
  getDepartmentProgressReport,
  getArtistWorkloadReport,
  getOverdueTasksReport,
  getAnalyticsReport,
  getEmployeePerformanceReport
};
async function getEmployeePerformanceReport(artistId) {
  const pool = await sql.connect(config);

  // 1. Employee Info
  const userRes = await pool.request()
    .input('UserId', sql.BigInt, artistId)
    .query(`
      SELECT u.UserId AS id, u.EmployeeCode AS employeeCode, u.FullName AS fullName,
             u.Email AS email, u.CreatedDate AS joiningDate, u.IsActive AS isActive,
             d.DepartmentName AS departmentName, r.RoleName AS roleName, t.TeamName AS teamName,
             rm.FullName AS reportingManager
      FROM UserMaster u
      LEFT JOIN DepartmentMaster d ON u.DepartmentID = d.DepartmentId
      LEFT JOIN RoleMaster r ON u.RoleID = r.RoleId
      LEFT JOIN TeamMaster t ON u.TeamID = t.TeamId
      LEFT JOIN UserMaster rm ON u.ReportingManagerID = rm.UserId
      WHERE u.UserId = @UserId
    `);

  const employeeInfo = userRes.recordset[0] || null;
  if (!employeeInfo) throw new Error('Employee not found');

  // 2. KPI / Summary (Reuse Artist Workload logic specifically for this user)
  const kpiRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT
        COUNT(DISTINCT t.TaskID) AS activeTasks,
        SUM(CASE WHEN COALESCE(ta.StatusID, t.StatusID) = 2 THEN 1 ELSE 0 END) AS inProgress,
        SUM(CASE WHEN COALESCE(ta.StatusID, t.StatusID) = 3 THEN 1 ELSE 0 END) AS reviews,
        SUM(CASE WHEN COALESCE(ta.StatusID, t.StatusID) = 5 THEN 1 ELSE 0 END) AS reworks,
        SUM(CASE WHEN COALESCE(ta.StatusID, t.StatusID) = 4 THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN t.DueDate < GETDATE() AND (COALESCE(ta.StatusID, t.StatusID) IS NULL OR COALESCE(ta.StatusID, t.StatusID) != 4) THEN 1 ELSE 0 END) AS overdue,
        ROUND(SUM(ISNULL(ta.TargetHours, t.EstimatedHours)) / 8.0, 2) AS targetBid,
        ROUND(SUM(ISNULL(tl.actualHours, 0)) / 8.0, 2) AS actualBid,
        ROUND(SUM(ISNULL(ta.TargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0, 2) AS remainingBid
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      LEFT JOIN (
        SELECT TaskID, SUM(CASE WHEN EndTime IS NOT NULL THEN HoursWorked ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0 END) AS actualHours
        FROM TimeLog GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      WHERE ta.UserID = @ArtistId
    `);
  const kpi = kpiRes.recordset[0] || {};

  // 3. Trends (7, 30, 90 days)
  const trendQueries = [7, 30, 90].map(days => {
    return pool.request()
      .input('ArtistId', sql.BigInt, artistId)
      .query(`
        SELECT
          ${days} AS days,
          COUNT(DISTINCT CASE WHEN th.NewStatusID = 4 AND th.ChangedDate >= DATEADD(day, -${days}, GETDATE()) THEN th.TaskID END) AS tasksCompleted,
          COUNT(DISTINCT CASE WHEN th.NewStatusID = 2 AND th.ChangedDate >= DATEADD(day, -${days}, GETDATE()) THEN th.TaskID END) AS tasksStarted,
          COUNT(DISTINCT CASE WHEN tr.CreatedDate >= DATEADD(day, -${days}, GETDATE()) THEN tr.ReviewID END) AS reviewSubmissions,
          COUNT(DISTINCT CASE WHEN th.NewStatusID = 5 AND th.ChangedDate >= DATEADD(day, -${days}, GETDATE()) THEN th.TaskID END) AS reworks,
          ROUND(ISNULL(SUM(CASE WHEN tl.StartTime >= DATEADD(day, -${days}, GETDATE()) THEN ISNULL(tl.HoursWorked, DATEDIFF(SECOND, tl.StartTime, GETDATE()) / 3600.0) ELSE 0 END), 0), 2) AS loggedHours
        FROM UserMaster u
        LEFT JOIN TaskHistory th ON th.ChangedBy = u.UserId
        LEFT JOIN TaskReview tr ON tr.TaskID IN (SELECT TaskID FROM TaskAssignment WHERE UserID = u.UserId) AND tr.CreatedBy = u.UserId
        LEFT JOIN TimeLog tl ON tl.UserID = u.UserId
        WHERE u.UserId = @ArtistId
      `);
  });

  const trendResults = await Promise.all(trendQueries);
  const trends = {
    '7Days': trendResults[0].recordset[0],
    '30Days': trendResults[1].recordset[0],
    '90Days': trendResults[2].recordset[0]
  };

  // 4. Activity History (Unified timeline of top 50 events)
  const historyRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT TOP 50 * FROM (
        -- Task Status Changes
        SELECT th.ChangedDate AS eventDate, 'Status Change' AS eventType,
               'Changed status to ' + ISNULL(ns.StatusName, 'Unknown') AS description,
               t.TaskCode AS taskCode, t.TaskID as taskId
        FROM TaskHistory th
        JOIN TaskMaster t ON th.TaskID = t.TaskID
        LEFT JOIN StatusMaster ns ON th.NewStatusID = ns.StatusId
        WHERE th.ChangedBy = @ArtistId

        UNION ALL

        -- Reviews Submitted
        SELECT tr.CreatedDate AS eventDate, 'Review Submitted' AS eventType,
               'Submitted review version ' + ISNULL(tr.VersionNumber, '1') AS description,
               t.TaskCode AS taskCode, t.TaskID as taskId
        FROM TaskReview tr
        JOIN TaskMaster t ON tr.TaskID = t.TaskID
        WHERE tr.CreatedBy = @ArtistId

        UNION ALL

        -- TimeLog sessions
        SELECT tl.StartTime AS eventDate, 'Work Logged' AS eventType,
               'Logged ' + CAST(ROUND(ISNULL(tl.HoursWorked, DATEDIFF(SECOND, tl.StartTime, GETDATE()) / 3600.0), 2) AS VARCHAR) + ' hours' AS description,
               t.TaskCode AS taskCode, t.TaskID as taskId
        FROM TimeLog tl
        JOIN TaskMaster t ON tl.TaskID = t.TaskID
        WHERE tl.UserID = @ArtistId

        UNION ALL

        -- Assignments
        SELECT tah.AssignedDate AS eventDate, 'Task Assigned' AS eventType,
               'Assigned task (' + ISNULL(tah.AssignmentType, '') + ')' AS description,
               t.TaskCode AS taskCode, t.TaskID as taskId
        FROM TaskAssignmentHistory tah
        JOIN TaskMaster t ON tah.TaskID = t.TaskID
        WHERE tah.AssignedToUserID = @ArtistId
      ) combined
      ORDER BY eventDate DESC
    `);
  const history = historyRes.recordset || [];

  // 5. Complexity Breakdown (using shared complexity resolution)
  const complexityRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT
        c.complexity,
        COUNT(t.TaskID) as taskCount
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      CROSS APPLY (
        SELECT ${TASK_COMPLEXITY_S_SQL} AS complexity
      ) c
      WHERE ta.UserID = @ArtistId
      GROUP BY c.complexity
    `);

  const complexityBreakdown = complexityRes.recordset || [];

  // 6. Overdue Tasks Details
  const overdueRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT
        t.TaskID AS taskId,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        s.ShotCode AS shotCode,
        wsm.StageName AS stage,
        t.DueDate AS dueDate,
        DATEDIFF(day, t.DueDate, GETDATE()) AS daysOverdue,
        ROUND(ISNULL(ta.TargetHours, t.EstimatedHours) / 8.0, 2) AS targetBid,
        ROUND(ISNULL(tl.actualHours, 0) / 8.0, 2) AS actualBid,
        ROUND((ISNULL(ta.TargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0, 2) AS remainingBid,
        ISNULL(st.StatusName, 'Unassigned') AS status,
        ${TASK_COMPLEXITY_S_SQL} AS complexity
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON COALESCE(ta.StatusID, t.StatusID) = st.StatusId
      LEFT JOIN (
        SELECT TaskID, SUM(CASE WHEN EndTime IS NOT NULL THEN HoursWorked ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0 END) AS actualHours
        FROM TimeLog GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      WHERE ta.UserID = @ArtistId
        AND t.DueDate < GETDATE()
        AND (COALESCE(ta.StatusID, t.StatusID) IS NULL OR COALESCE(ta.StatusID, t.StatusID) != 4)
      ORDER BY daysOverdue DESC
    `);

  const overdueTasks = overdueRes.recordset || [];

  // 7. Current Tasks
  const currentTasksRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT
        t.TaskID AS taskId,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        s.ShotCode AS shotCode,
        wsm.StageName AS stage,
        t.DueDate AS dueDate,
        ROUND(ISNULL(ta.TargetHours, t.EstimatedHours) / 8.0, 2) AS targetBid,
        ROUND(ISNULL(t.EstimatedHours, 0) / 8.0, 2) AS estimatedBid,
        ROUND(ISNULL(tl.actualHours, 0) / 8.0, 2) AS actualBid,
        ROUND((ISNULL(ta.TargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0, 2) AS remainingBid,
        ISNULL(st.StatusName, 'Unassigned') AS status,
        ${TASK_COMPLEXITY_S_SQL} AS complexity
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON COALESCE(ta.StatusID, t.StatusID) = st.StatusId
      LEFT JOIN (
        SELECT TaskID, SUM(CASE WHEN EndTime IS NOT NULL THEN HoursWorked ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0 END) AS actualHours
        FROM TimeLog GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      WHERE ta.UserID = @ArtistId
      ORDER BY t.CreatedDate DESC
    `);
  const currentTasks = currentTasksRes.recordset || [];

  // 8. Task Timelogs
  const timeLogListRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT
        tl.LogID AS logId,
        tl.TaskID AS taskId,
        tl.StartTime AS startTime,
        tl.EndTime AS endTime,
        tl.HoursWorked AS hoursWorked,
        CASE WHEN tl.EndTime IS NULL THEN 1 ELSE 0 END AS isActive
      FROM TimeLog tl
      WHERE tl.UserID = @ArtistId
      ORDER BY tl.StartTime DESC
    `);
  const timeLogs = timeLogListRes.recordset || [];

  return {
    employeeInfo,
    kpi,
    trends,
    history,
    complexityBreakdown,
    overdueTasks,
    currentTasks,
    timeLogs
  };
}
