const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL,
  BREAK_IDLE_SECONDS_SQL,
  buildTrainingStatusObject,
  resolveAvailabilityWindow,
  computeArtistAvailabilityMap
} = require('../utils/resourceReportHelper');
const { hasWorkStatusTable } = require('./workStatusService');

function periodExprSql(dateCol, periodType) {
  if (periodType === 'monthly') {
    return `CONVERT(VARCHAR(7), ${dateCol}, 120)`; // YYYY-MM
  }
  if (periodType === 'weekly') {
    // Monday-start week key (Monday YYYY-MM-DD of that Mon-Sat week)
    return `CONVERT(VARCHAR(10), DATEADD(DAY, -((DATEDIFF(DAY, '1900-01-01', CAST(${dateCol} AS DATE)) % 7 + 7) % 7), CAST(${dateCol} AS DATE)), 120)`;
  }
  return `CONVERT(VARCHAR(10), ${dateCol}, 120)`; // YYYY-MM-DD
}

/**
 * REPORT 4: Date-wise Department & Project Utilization (Pivot + Time-Series + Drill-Down)
 */
async function getDateWiseUtilizationReport({ filters, scope, pagination }) {
  const pool = await sql.connect(config);
  const availWindow = await resolveAvailabilityWindow(pool, filters);
  const { availStart, availEnd } = availWindow;

  const effDeptId = scope.scopeLevel === 'studio' ? filters.departmentId : scope.departmentId;
  const effStageId = scope.scopeLevel === 'studio' ? (filters.stageId || scope.stageId) : scope.stageId;
  const effArtistId = scope.scopeLevel === 'self' ? scope.artistId : filters.artistId;

  const avail = await computeArtistAvailabilityMap(pool, {
    availStart,
    availEnd,
    departmentId: effDeptId,
    artistId: effArtistId,
    leadId: filters.leadId,
    includeLeads: Boolean(filters.includeLeads)
  });

  const periodType = filters.periodType || 'daily';

  const assignWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    'CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate'
  ];
  const timeWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    'tl.WorkDate BETWEEN @StartDate AND @EndDate'
  ];

  const bindParams = (req) => {
    req.input('StartDate', sql.Date, availStart);
    req.input('EndDate', sql.Date, availEnd);
    if (filters.projectId) req.input('ProjectId', sql.BigInt, filters.projectId);
    if (effStageId) req.input('StageId', sql.BigInt, effStageId);
    if (effArtistId) req.input('ArtistId', sql.BigInt, effArtistId);
    if (filters.leadId) req.input('LeadId', sql.BigInt, filters.leadId);
    return req;
  };

  if (filters.projectId) {
    assignWhere.push('pm.ProjectId = @ProjectId');
    timeWhere.push('pm.ProjectId = @ProjectId');
  }
  if (effStageId) {
    assignWhere.push('t.WorkflowStageID = @StageId');
    timeWhere.push('t.WorkflowStageID = @StageId');
  }
  if (effArtistId) {
    assignWhere.push('ta.UserID = @ArtistId');
    timeWhere.push('tl.UserID = @ArtistId');
  }
  if (filters.leadId) {
    assignWhere.push('(ta.AssignedBy = @LeadId OR u_a.ReportingManagerId = @LeadId)');
    timeWhere.push(`(u_t.ReportingManagerId = @LeadId OR EXISTS (SELECT 1 FROM TaskAssignment ta_ld WHERE ta_ld.TaskID = tl.TaskID AND ta_ld.UserID = tl.UserID AND ta_ld.AssignedBy = @LeadId))`);
  }

  // 1. Period x Department x Project x Artist aggregated grain (pre-aggregated independently for AssignCTE & TimeCTE)
  const assignPeriodExpr = periodExprSql('ta.AssignedDate', periodType);
  const timePeriodExpr = periodExprSql('tl.WorkDate', periodType);

  const req = bindParams(createTimedRequest(pool));
  const detailRes = await req.query(`
    WITH AssignGrain AS (
      SELECT
        ${assignPeriodExpr} AS PeriodKey,
        t.WorkflowStageID AS StageId,
        ISNULL(w.StageName, 'General') AS DepartmentName,
        pm.ProjectId,
        pm.ProjectCode,
        pm.ProjectName,
        ta.UserID AS ArtistId,
        ISNULL(u_a.FullName, 'Unknown') AS ArtistName,
        SUM(ISNULL(ta.TargetHours, 0)) / ${BID_HOURS} AS AssignedBid
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN UserMaster u_a ON ta.UserID = u_a.UserId
      WHERE ${assignWhere.join(' AND ')}
      GROUP BY ${assignPeriodExpr}, t.WorkflowStageID, w.StageName, pm.ProjectId, pm.ProjectCode, pm.ProjectName, ta.UserID, u_a.FullName
    ),
    TimeGrain AS (
      SELECT
        ${timePeriodExpr} AS PeriodKey,
        t.WorkflowStageID AS StageId,
        ISNULL(w.StageName, 'General') AS DepartmentName,
        pm.ProjectId,
        pm.ProjectCode,
        pm.ProjectName,
        tl.UserID AS ArtistId,
        ISNULL(u_t.FullName, 'Unknown') AS ArtistName,
        SUM(${TIMELOG_HOURS_SQL('tl')}) / ${BID_HOURS} AS UtilizedBid
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN UserMaster u_t ON tl.UserID = u_t.UserId
      WHERE ${timeWhere.join(' AND ')}
      GROUP BY ${timePeriodExpr}, t.WorkflowStageID, w.StageName, pm.ProjectId, pm.ProjectCode, pm.ProjectName, tl.UserID, u_t.FullName
    )
    SELECT
      COALESCE(a.PeriodKey, tm.PeriodKey) AS periodKey,
      COALESCE(a.StageId, tm.StageId) AS stageId,
      COALESCE(a.DepartmentName, tm.DepartmentName) AS departmentName,
      COALESCE(a.ProjectId, tm.ProjectId) AS projectId,
      COALESCE(a.ProjectCode, tm.ProjectCode) AS projectCode,
      COALESCE(a.ProjectName, tm.ProjectName) AS projectName,
      COALESCE(a.ArtistId, tm.ArtistId) AS artistId,
      COALESCE(a.ArtistName, tm.ArtistName) AS artistName,
      ISNULL(a.AssignedBid, 0) AS assignedBid,
      ISNULL(tm.UtilizedBid, 0) AS utilizedBid
    FROM AssignGrain a
    FULL OUTER JOIN TimeGrain tm
      ON a.PeriodKey = tm.PeriodKey
      AND a.StageId = tm.StageId
      AND a.ProjectId = tm.ProjectId
      AND a.ArtistId = tm.ArtistId
    ORDER BY periodKey DESC, departmentName ASC, projectCode ASC, artistName ASC
  `);

  // 2. Break & Idle by Period & Department (strictly non-productive)
  const breakIdleByDept = new Map();
  const breakIdleByPeriod = new Map();
  if (await hasWorkStatusTable(pool)) {
    const wsReq = createTimedRequest(pool);
    wsReq.input('StartDate', sql.Date, availStart);
    wsReq.input('EndDate', sql.Date, availEnd);
    if (effArtistId) wsReq.input('ArtistId', sql.BigInt, effArtistId);
    if (effStageId) wsReq.input('StageId', sql.BigInt, effStageId);
    if (filters.projectId) wsReq.input('ProjectId', sql.BigInt, filters.projectId);

    const wsPeriodExpr = periodExprSql('ws.WorkDate', periodType);
    const wsWhere = ["ws.WorkDate BETWEEN @StartDate AND @EndDate", "ws.StatusType IN ('BREAK', 'IDLE')"];
    if (effArtistId) wsWhere.push('ws.UserID = @ArtistId');
    if (effStageId) {
      wsWhere.push(`LOWER(LTRIM(RTRIM(ISNULL(d.DepartmentName, '')))) = LOWER(LTRIM(RTRIM((SELECT TOP 1 StageName FROM WorkflowStageMaster WHERE StageId = @StageId))))`);
    }
    if (filters.projectId) wsWhere.push('ws.RelatedProjectID = @ProjectId');

    const wsRes = await wsReq.query(`
      SELECT
        ${wsPeriodExpr} AS periodKey,
        ISNULL(w.StageId, 0) AS stageId,
        ISNULL(w.StageName, ISNULL(d.DepartmentName, 'Unassigned')) AS departmentName,
        SUM(CASE WHEN ws.StatusType = 'BREAK' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS breakHours,
        SUM(CASE WHEN ws.StatusType = 'IDLE' THEN ${BREAK_IDLE_SECONDS_SQL('ws')} ELSE 0 END) / 3600.0 AS idleHours
      FROM ArtistWorkStatusLog ws
      LEFT JOIN UserMaster u ON ws.UserID = u.UserId
      LEFT JOIN DepartmentMaster d ON ISNULL(ws.DepartmentID, u.HomeDepartmentId) = d.DepartmentId
      LEFT JOIN WorkflowStageMaster w ON LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
      WHERE ${wsWhere.join(' AND ')}
      GROUP BY ${wsPeriodExpr}, ISNULL(w.StageId, 0), ISNULL(w.StageName, ISNULL(d.DepartmentName, 'Unassigned'))
    `);

    for (const r of wsRes.recordset || []) {
      const dept = r.departmentName || 'Unassigned';
      const curD = breakIdleByDept.get(dept) || { breakHours: 0, idleHours: 0 };
      curD.breakHours = round2(curD.breakHours + Number(r.breakHours || 0));
      curD.idleHours = round2(curD.idleHours + Number(r.idleHours || 0));
      breakIdleByDept.set(dept, curD);

      const curP = breakIdleByPeriod.get(r.periodKey) || { breakHours: 0, idleHours: 0 };
      curP.breakHours = round2(curP.breakHours + Number(r.breakHours || 0));
      curP.idleHours = round2(curP.idleHours + Number(r.idleHours || 0));
      breakIdleByPeriod.set(r.periodKey, curP);
    }
  }

  // 3. Build Department x Project Matrix (Pivot) & Period Timeline + Drill-down
  const projectColsMap = new Map();
  const pivotDeptMap = new Map(); // departmentName -> { departmentName, stageId, projects: Map(projectCode -> ...), artists: Map(...) }
  const periodMap = new Map();    // periodKey -> { periodKey, departments: Map(...) }

  for (const row of detailRes.recordset || []) {
    const pCode = row.projectCode || `PRJ_${row.projectId}`;
    if (!projectColsMap.has(pCode)) {
      projectColsMap.set(pCode, {
        projectId: Number(row.projectId),
        projectCode: pCode,
        projectName: row.projectName || pCode,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0
      });
    }

    const assignedBid = round2(row.assignedBid);
    const utilizedBid = round2(row.utilizedBid);
    const deptName = row.departmentName || 'General';
    const stageId = row.stageId ? Number(row.stageId) : null;

    // Accumulate Project column totals
    const pCol = projectColsMap.get(pCode);
    pCol.assignedBid = round2(pCol.assignedBid + assignedBid);
    pCol.utilizedBid = round2(pCol.utilizedBid + utilizedBid);
    pCol.remainingBid = round2(pCol.assignedBid - pCol.utilizedBid);

    // Pivot Department entry
    if (!pivotDeptMap.has(deptName)) {
      const deptKey = stageId ? `stage:${stageId}` : `dept:${deptName}`;
      const dAvail = avail.deptAvailabilityMap.get(deptKey) || { dailyAvailabilityBid: 0, approvedLeaveDays: 0 };
      const bi = breakIdleByDept.get(deptName) || { breakHours: 0, idleHours: 0 };
      pivotDeptMap.set(deptName, {
        stageId,
        departmentName: deptName,
        dailyAvailabilityBid: round2(dAvail.dailyAvailabilityBid || 0),
        approvedLeaveBid: round2(Number(dAvail.approvedLeaveDays || 0)),
        breakBid: round2((bi.breakHours || 0) / BID_HOURS),
        idleBid: round2((bi.idleHours || 0) / BID_HOURS),
        breakHours: bi.breakHours || 0,
        idleHours: bi.idleHours || 0,
        training: buildTrainingStatusObject(),
        totalAssignedBid: 0,
        totalUtilizedBid: 0,
        totalRemainingBid: 0,
        projectsMap: new Map(),
        artistsMap: new Map()
      });
    }
    const pd = pivotDeptMap.get(deptName);
    pd.totalAssignedBid = round2(pd.totalAssignedBid + assignedBid);
    pd.totalUtilizedBid = round2(pd.totalUtilizedBid + utilizedBid);

    if (!pd.projectsMap.has(pCode)) {
      pd.projectsMap.set(pCode, {
        projectId: Number(row.projectId),
        projectCode: pCode,
        projectName: row.projectName,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        artistsMap: new Map()
      });
    }
    const dp = pd.projectsMap.get(pCode);
    dp.assignedBid = round2(dp.assignedBid + assignedBid);
    dp.utilizedBid = round2(dp.utilizedBid + utilizedBid);
    dp.remainingBid = round2(dp.assignedBid - dp.utilizedBid);

    // Artist drill-down inside (Department -> Project -> Artist)
    const artKey = Number(row.artistId);
    if (!dp.artistsMap.has(artKey)) {
      dp.artistsMap.set(artKey, {
        artistId: artKey,
        artistName: row.artistName,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0
      });
    }
    const dpa = dp.artistsMap.get(artKey);
    dpa.assignedBid = round2(dpa.assignedBid + assignedBid);
    dpa.utilizedBid = round2(dpa.utilizedBid + utilizedBid);
    dpa.remainingBid = round2(dpa.assignedBid - dpa.utilizedBid);

    // Period bucket entry
    const pk = row.periodKey;
    if (!periodMap.has(pk)) {
      const pBi = breakIdleByPeriod.get(pk) || { breakHours: 0, idleHours: 0 };
      periodMap.set(pk, {
        periodKey: pk,
        periodType,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        breakHours: pBi.breakHours || 0,
        idleHours: pBi.idleHours || 0,
        departmentsMap: new Map()
      });
    }
    const per = periodMap.get(pk);
    per.assignedBid = round2(per.assignedBid + assignedBid);
    per.utilizedBid = round2(per.utilizedBid + utilizedBid);
    per.remainingBid = round2(per.assignedBid - per.utilizedBid);

    if (!per.departmentsMap.has(deptName)) {
      per.departmentsMap.set(deptName, {
        departmentName: deptName,
        stageId,
        assignedBid: 0,
        utilizedBid: 0,
        remainingBid: 0,
        projectsMap: new Map()
      });
    }
    const perd = per.departmentsMap.get(deptName);
    perd.assignedBid = round2(perd.assignedBid + assignedBid);
    perd.utilizedBid = round2(perd.utilizedBid + utilizedBid);
    perd.remainingBid = round2(perd.assignedBid - perd.utilizedBid);

    if (!perd.projectsMap.has(pCode)) {
      perd.projectsMap.set(pCode, { projectCode: pCode, projectId: Number(row.projectId), assignedBid: 0, utilizedBid: 0, remainingBid: 0 });
    }
    const perdp = perd.projectsMap.get(pCode);
    perdp.assignedBid = round2(perdp.assignedBid + assignedBid);
    perdp.utilizedBid = round2(perdp.utilizedBid + utilizedBid);
    perdp.remainingBid = round2(perdp.assignedBid - perdp.utilizedBid);
  }

  // Ensure departments with Approved Leave or Availability appear even with 0 project logs
  for (const [deptKey, dAvail] of avail.deptAvailabilityMap.entries()) {
    const dName = dAvail.departmentName || 'Unassigned';
    if (!pivotDeptMap.has(dName) && (!effStageId || dAvail.stageId === effStageId)) {
      const bi = breakIdleByDept.get(dName) || { breakHours: 0, idleHours: 0 };
      pivotDeptMap.set(dName, {
        stageId: dAvail.stageId,
        departmentName: dName,
        dailyAvailabilityBid: round2(dAvail.dailyAvailabilityBid || 0),
        approvedLeaveBid: round2(Number(dAvail.approvedLeaveDays || 0)),
        breakBid: round2((bi.breakHours || 0) / BID_HOURS),
        idleBid: round2((bi.idleHours || 0) / BID_HOURS),
        breakHours: bi.breakHours || 0,
        idleHours: bi.idleHours || 0,
        training: buildTrainingStatusObject(),
        totalAssignedBid: 0,
        totalUtilizedBid: 0,
        totalRemainingBid: 0,
        projectsMap: new Map(),
        artistsMap: new Map()
      });
    }
  }

  const projectColumns = Array.from(projectColsMap.values()).sort((a, b) => a.projectCode.localeCompare(b.projectCode));

  const departmentPivotRows = Array.from(pivotDeptMap.values()).map((pd) => {
    pd.totalRemainingBid = round2(pd.totalAssignedBid - pd.totalUtilizedBid);
    const projectCells = {};
    const projectDrillDown = [];
    for (const pCol of projectColumns) {
      const cell = pd.projectsMap.get(pCol.projectCode);
      if (cell) {
        const artists = Array.from(cell.artistsMap.values()).sort((a, b) => b.utilizedBid - a.utilizedBid);
        projectCells[pCol.projectCode] = {
          projectId: cell.projectId,
          projectCode: cell.projectCode,
          assignedBid: cell.assignedBid,
          utilizedBid: cell.utilizedBid,
          remainingBid: cell.remainingBid,
          isOverUtilized: cell.remainingBid < 0
        };
        projectDrillDown.push({
          projectId: cell.projectId,
          projectCode: cell.projectCode,
          projectName: cell.projectName,
          assignedBid: cell.assignedBid,
          utilizedBid: cell.utilizedBid,
          remainingBid: cell.remainingBid,
          artists
        });
      } else {
        projectCells[pCol.projectCode] = {
          projectId: pCol.projectId,
          projectCode: pCol.projectCode,
          assignedBid: 0,
          utilizedBid: 0,
          remainingBid: 0,
          isOverUtilized: false
        };
      }
    }

    return {
      stageId: pd.stageId,
      departmentName: pd.departmentName,
      dailyAvailabilityBid: pd.dailyAvailabilityBid,
      approvedLeaveBid: pd.approvedLeaveBid,
      breakBid: pd.breakBid,
      idleBid: pd.idleBid,
      breakHours: pd.breakHours,
      idleHours: pd.idleHours,
      training: pd.training,
      assignedBid: pd.totalAssignedBid,
      utilizedBid: pd.totalUtilizedBid,
      remainingBid: pd.totalRemainingBid,
      capacityUtilizationPct: calcPctOrNull(pd.totalUtilizedBid, pd.dailyAvailabilityBid),
      projectCells,
      drillDown: projectDrillDown
    };
  }).sort((a, b) => a.departmentName.localeCompare(b.departmentName));

  const allPeriods = Array.from(periodMap.values()).map((per) => ({
    periodKey: per.periodKey,
    periodType: per.periodType,
    assignedBid: per.assignedBid,
    utilizedBid: per.utilizedBid,
    remainingBid: per.remainingBid,
    breakHours: per.breakHours,
    idleHours: per.idleHours,
    departments: Array.from(per.departmentsMap.values()).map((d) => ({
      departmentName: d.departmentName,
      stageId: d.stageId,
      assignedBid: d.assignedBid,
      utilizedBid: d.utilizedBid,
      remainingBid: d.remainingBid,
      projects: Array.from(d.projectsMap.values())
    })).sort((a, b) => a.departmentName.localeCompare(b.departmentName))
  })).sort((a, b) => b.periodKey.localeCompare(a.periodKey));

  const grandAssigned = round2(departmentPivotRows.reduce((s, r) => s + r.assignedBid, 0));
  const grandUtilized = round2(departmentPivotRows.reduce((s, r) => s + r.utilizedBid, 0));
  const grandAvail = round2(departmentPivotRows.reduce((s, r) => s + r.dailyAvailabilityBid, 0));

  const { page, pageSize, offset } = pagination;
  const totalRecords = allPeriods.length;
  const pagedPeriods = allPeriods.slice(offset, offset + pageSize);

  return {
    success: true,
    reportType: 'date-utilization',
    scope: scope.scopeLevel,
    rolePopulation: filters.includeLeads ? 'artists_and_leads' : 'artists_only',
    periodType,
    window: availWindow,
    pagination: {
      page,
      pageSize,
      totalRecords,
      totalPages: Math.max(1, Math.ceil(totalRecords / pageSize))
    },
    projectColumns,
    grandTotal: {
      dailyAvailabilityBid: grandAvail,
      assignedBid: grandAssigned,
      utilizedBid: grandUtilized,
      remainingBid: round2(grandAssigned - grandUtilized),
      capacityUtilizationPct: calcPctOrNull(grandUtilized, grandAvail),
      approvedLeaveBid: round2(departmentPivotRows.reduce((s, r) => s + r.approvedLeaveBid, 0)),
      breakHours: round2(departmentPivotRows.reduce((s, r) => s + r.breakHours, 0)),
      idleHours: round2(departmentPivotRows.reduce((s, r) => s + r.idleHours, 0)),
      training: buildTrainingStatusObject()
    },
    departmentPivot: departmentPivotRows,
    items: pagedPeriods
  };
}

module.exports = {
  getDateWiseUtilizationReport
};
