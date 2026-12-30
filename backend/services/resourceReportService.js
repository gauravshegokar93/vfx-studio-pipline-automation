const { sql, config } = require('../config/db');
const {
  BID_HOURS,
  TEAM_LEAD_ROLES,
  createTimedRequest,
  round2,
  TIMELOG_HOURS_SQL,
  resolveAvailabilityWindow,
  computeArtistAvailabilityMap
} = require('../utils/resourceReportHelper');
const { effectiveTaskStatusIdSql, TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL } = require('../utils/taskStatusHelper');

const EFF_TASK_STATUS_SQL = effectiveTaskStatusIdSql('t', 'ta_agg');

const LEAD_ROLE_SET = new Set(TEAM_LEAD_ROLES.map((r) => r.toLowerCase()));

/**
 * Canonical Department Row Order.
 */
const EXCEL_DEPARTMENTS = ['CG', 'Comp', 'Paint', 'Roto'];

/**
 * Final Simplified Resource Utilization Columns (1..11 before Grand Total column #12):
 *   LEAD, LEAVE, FMK, CROCS, ALO, GCPWINTER, DINER, TLH, EFEN, ERSO, BBU (+ Grand Total)
 *
 * Verified sources:
 *   - LEAD: TimeLog working hours logged by Team Lead / Lead / Department Supervisor roles / 8.0
 *   - LEAVE: LeaveRequest (Status = Approved, IsDeleted = 0) Mon-Sat working days via computeArtistAvailabilityMap
 *   - Project columns: TimeLog working hours logged by non-lead eligible production artists / 8.0
 *       (partitioned by role so Team Lead hours in LEAD and Artist hours in projects never double-count)
 *       - 'CROCS' maps to ProjectCode 'CROCKS'
 *       - 'ERSO' maps to ProjectCode 'EL_Ruso'
 *       - 'ALO' has no ProjectMaster record in DB (reported as unavailable / 0, never fabricated)
 */
const EXCEL_TEMPLATE_COLUMNS = [
  { key: 'LEAD', label: 'LEAD', kind: 'lead', tracked: true, sourceNote: 'Verified Team Lead TimeLog working hours / 8.0 (partitioned to avoid double-counting with project columns).' },
  { key: 'LEAVE', label: 'LEAVE', kind: 'leave', tracked: true, sourceNote: 'Approved LeaveRequest Mon-Sat working days (existing calculation).' },
  { key: 'FMK', label: 'FMK', kind: 'project', projectCode: 'FMK', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode FMK.' },
  { key: 'CROCS', label: 'CROCS', kind: 'project', projectCode: 'CROCKS', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode CROCKS.' },
  { key: 'ALO', label: 'ALO', kind: 'unavailable', tracked: false, sourceNote: 'Project ALO does not exist in ProjectMaster (reported as 0, never fabricated).' },
  { key: 'GCPWINTER', label: 'GCPWINTER', kind: 'project', projectCode: 'GCPWINTER', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode GCPWINTER.' },
  { key: 'DINER', label: 'DINER', kind: 'project', projectCode: 'DINER', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode DINER.' },
  { key: 'TLH', label: 'TLH', kind: 'project', projectCode: 'TLH', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode TLH.' },
  { key: 'EFEN', label: 'EFEN', kind: 'project', projectCode: 'EFEN', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode EFEN.' },
  { key: 'ERSO', label: 'ERSO', kind: 'project', projectCode: 'EL_Ruso', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode EL_Ruso (ERSO_* tasks).' },
  { key: 'BBU', label: 'BBU', kind: 'project', projectCode: 'BBU', tracked: true, sourceNote: 'Eligible Artist TimeLog hours / 8.0 for ProjectCode BBU.' }
];

const PROJECT_CODE_TO_COL_KEY = new Map();
for (const col of EXCEL_TEMPLATE_COLUMNS) {
  if (col.kind === 'project' && col.projectCode) {
    PROJECT_CODE_TO_COL_KEY.set(col.projectCode.toUpperCase(), col.key);
  }
}

async function resolveDepartmentMapping(pool, departmentId) {
  if (!departmentId) return null;
  const req = createTimedRequest(pool);
  req.input('DepartmentId', sql.BigInt, departmentId);
  const res = await req.query(`
    SELECT TOP 1
      d.DepartmentId AS departmentId,
      d.DepartmentName AS departmentName,
      w.StageId AS stageId
    FROM DepartmentMaster d
    LEFT JOIN WorkflowStageMaster w
      ON LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
    WHERE d.DepartmentId = @DepartmentId
  `);
  return res.recordset?.[0] || null;
}

/**
 * REPORT 1: Overall Resource Utilization — Final Simplified Pivot
 *
 * Rows (exact order): CG, Comp, Paint, Roto, Grand Total
 * Columns (exact order): LEAD, LEAVE, FMK, CROCS, ALO, GCPWINTER, DINER, TLH, EFEN, ERSO, BBU, Grand Total
 *
 * Calculation Rules:
 *   1. Project columns: Eligible productive TimeLog hours (Artist / QC Artist) / 8.0
 *   2. LEAD: Verified Team Lead working-hour TimeLog records / 8.0
 *   3. LEAVE: Existing approved LeaveRequest Mon-Sat calculation
 *   4. Grand Total: Sum of applicable row/column values preserving decimal precision
 */
async function getResourceUtilizationReport({ filters, scope, pagination = null, pool: externalPool = null }) {
  const pool = externalPool || (await sql.connect(config));
  const availWindow = await resolveAvailabilityWindow(pool, filters);
  const { availStart, availEnd } = availWindow;

  const requestedDeptId = scope.scopeLevel === 'studio' ? filters.departmentId : scope.departmentId;
  let effStageId = scope.scopeLevel === 'studio' ? (filters.stageId || scope.stageId) : scope.stageId;
  let targetDeptName = scope.scopeLevel !== 'studio' ? scope.departmentName : null;

  if (!effStageId && requestedDeptId) {
    const mapping = await resolveDepartmentMapping(pool, requestedDeptId);
    if (mapping) {
      effStageId = mapping.stageId ? Number(mapping.stageId) : null;
      targetDeptName = mapping.departmentName || targetDeptName;
    }
  } else if (effStageId && !targetDeptName) {
    const stReq = createTimedRequest(pool);
    stReq.input('StageIdLookup', sql.BigInt, effStageId);
    const stRes = await stReq.query('SELECT TOP 1 StageName FROM WorkflowStageMaster WHERE StageId = @StageIdLookup');
    targetDeptName = stRes.recordset?.[0]?.StageName || null;
  }

  const effArtistId = scope.scopeLevel === 'self' ? scope.artistId : filters.artistId;

  // 1. Existing Approved Leave calculation (Mon-Sat deduplicated via computeArtistAvailabilityMap)
  const hasEntityNarrowingForLeave = Boolean(
    filters.projectId ||
    filters.sequenceId ||
    filters.importBatchId ||
    filters.batch ||
    filters.shotCode ||
    filters.statusId ||
    filters.unassignedOnly
  );
  const avail = await computeArtistAvailabilityMap(pool, {
    availStart,
    availEnd,
    departmentId: requestedDeptId,
    artistId: effArtistId,
    leadId: filters.leadId,
    includeLeads: Boolean(filters.includeLeads)
  });

  // 2. Eligible TimeLog hours / 8.0 grouped by (Department, ProjectCode, RoleName)
  const timeWhere = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    "ISNULL(r_u.RoleName, '') <> 'Super Admin'",
    'ISNULL(u_t.RoleId, 0) <> 1'
  ];

  const req = createTimedRequest(pool);
  if (filters.projectId) {
    req.input('ProjectId', sql.BigInt, filters.projectId);
    timeWhere.push('pm.ProjectId = @ProjectId');
  }
  if (filters.sequenceId) {
    req.input('SequenceId', sql.BigInt, filters.sequenceId);
    timeWhere.push('seq.SequenceId = @SequenceId');
  }
  if (effStageId) {
    req.input('StageId', sql.BigInt, effStageId);
    timeWhere.push('t.WorkflowStageID = @StageId');
  } else if (requestedDeptId) {
    req.input('ReqDeptId', sql.BigInt, requestedDeptId);
    timeWhere.push('u_t.HomeDepartmentId = @ReqDeptId');
  }
  if (effArtistId) {
    req.input('ArtistId', sql.BigInt, effArtistId);
    timeWhere.push('tl.UserID = @ArtistId');
  }
  if (filters.leadId) {
    req.input('LeadId', sql.BigInt, filters.leadId);
    timeWhere.push(`(
      u_t.ReportingManagerId = @LeadId
      OR EXISTS (SELECT 1 FROM TaskAssignment ta_ld WHERE ta_ld.TaskID = tl.TaskID AND ta_ld.UserID = tl.UserID AND ta_ld.AssignedBy = @LeadId)
    )`);
  }
  if (filters.shotCode) {
    req.input('ShotSearch', sql.NVarChar, `%${filters.shotCode}%`);
    timeWhere.push('sm.ShotCode LIKE @ShotSearch');
  }
  if (filters.unassignedOnly) {
    timeWhere.push('(ISNULL(ta_agg.AssignmentCount, 0) = 0 AND ISNULL(t.StatusID, 1) != 4)');
  } else if (filters.statusId) {
    req.input('StatusId', sql.BigInt, filters.statusId);
    timeWhere.push(`(${EFF_TASK_STATUS_SQL}) = @StatusId`);
  }
  if (filters.hasDateFilter) {
    req.input('StartDate', sql.Date, availStart);
    req.input('EndDate', sql.Date, availEnd);
    timeWhere.push('tl.WorkDate BETWEEN @StartDate AND @EndDate');
  }

  const needsBatchJoin = Boolean(filters.importBatchId || filters.batch);
  const batchApplySql = needsBatchJoin
    ? `
      OUTER APPLY (
        SELECT TOP 1 ib.ImportBatchID, ibr.Batch
        FROM ImportBatchRow ibr
        INNER JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
        WHERE ib.ProjectID = pm.ProjectId
          AND ib.ImportStatus = 'APPROVED'
          AND (ibr.ShotName = sm.ShotCode OR ibr.ClientShotName = sm.ShotCode)
        ORDER BY
          CASE WHEN (ibr.Episode = seq.SequenceCode OR ibr.Episode = rm.ReelName) THEN 0 ELSE 1 END ASC,
          ibr.CreatedDate DESC,
          ibr.BatchRowID DESC
      ) ibr_m
    `
    : '';
  if (filters.importBatchId) {
    req.input('ImportBatchId', sql.BigInt, filters.importBatchId);
    timeWhere.push('ibr_m.ImportBatchID = @ImportBatchId');
  }
  if (filters.batch) {
    req.input('BatchCode', sql.NVarChar, filters.batch);
    timeWhere.push("LTRIM(RTRIM(ISNULL(ibr_m.Batch, ''))) = @BatchCode");
  }

  const needsStatusJoin = Boolean(filters.statusId || filters.unassignedOnly);
  const statusJoinSql = needsStatusJoin
    ? `
      LEFT JOIN (
        SELECT TaskID, ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL}
        FROM TaskAssignment
        GROUP BY TaskID
      ) ta_agg ON t.TaskID = ta_agg.TaskID
    `
    : '';

  const tlRes = await req.query(`
    SELECT
      COALESCE(w.StageName, d_u.DepartmentName, 'General') AS departmentName,
      pm.ProjectCode AS projectCode,
      pm.ProjectName AS projectName,
      ISNULL(r_u.RoleName, '') AS roleName,
      SUM(${TIMELOG_HOURS_SQL('tl')}) / ${BID_HOURS} AS dailySum
    FROM TimeLog tl
    INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
    INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
    INNER JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
    INNER JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
    INNER JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
    LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
    LEFT JOIN UserMaster u_t ON tl.UserID = u_t.UserId
    LEFT JOIN RoleMaster r_u ON u_t.RoleId = r_u.RoleId
    LEFT JOIN DepartmentMaster d_u ON u_t.HomeDepartmentId = d_u.DepartmentId
    ${statusJoinSql}
    ${batchApplySql}
    WHERE ${timeWhere.join(' AND ')}
    GROUP BY COALESCE(w.StageName, d_u.DepartmentName, 'General'), pm.ProjectCode, pm.ProjectName, ISNULL(r_u.RoleName, '')
  `);

  // 3. Populate 4-department x 11-category matrix cleanly partitioned by role
  const canonicalDeptLookup = new Map(EXCEL_DEPARTMENTS.map((d) => [d.toLowerCase(), d]));
  const cellAccum = new Map();
  for (const dept of EXCEL_DEPARTMENTS) {
    cellAccum.set(dept, {});
  }

  const unmappedProjectsMap = new Map();

  for (const r of tlRes.recordset || []) {
    const rawDept = String(r.departmentName || '').trim();
    const dept = canonicalDeptLookup.get(rawDept.toLowerCase());
    if (!dept) continue;

    const pCode = String(r.projectCode || '').trim();
    const roleLower = String(r.roleName || '').trim().toLowerCase();
    const dailyVal = Number(r.dailySum || 0);
    const bucket = cellAccum.get(dept);

    if (LEAD_ROLE_SET.has(roleLower)) {
      // Verified Team Lead TimeLog working hours / 8.0 -> LEAD column (never duplicated into project columns)
      bucket.LEAD = (bucket.LEAD || 0) + dailyVal;
      continue;
    }

    const colKey = PROJECT_CODE_TO_COL_KEY.get(pCode.toUpperCase());
    if (colKey) {
      bucket[colKey] = (bucket[colKey] || 0) + dailyVal;
    } else if (dailyVal > 0) {
      const prev = unmappedProjectsMap.get(pCode) || { projectCode: pCode, projectName: r.projectName || pCode, dailySum: 0 };
      prev.dailySum = round2(prev.dailySum + dailyVal);
      unmappedProjectsMap.set(pCode, prev);
    }
  }

  // Add LEAVE column from existing approved Mon-Sat leave calculation
  if (!hasEntityNarrowingForLeave) {
    for (const dEntry of avail.deptAvailabilityMap.values()) {
      const dept = canonicalDeptLookup.get(String(dEntry.departmentName || '').trim().toLowerCase());
      if (dept) {
        cellAccum.get(dept).LEAVE = (cellAccum.get(dept).LEAVE || 0) + Number(dEntry.approvedLeaveDays || 0);
      }
    }
  }

  // Determine visible departments preserving canonical order (CG, Comp, Paint, Roto) and RBAC scope
  let visibleDepartments = [...EXCEL_DEPARTMENTS];
  const scopedDeptCanon = targetDeptName ? canonicalDeptLookup.get(String(targetDeptName).trim().toLowerCase()) : null;
  if (scopedDeptCanon) {
    visibleDepartments = [scopedDeptCanon];
  } else if (filters.search) {
    const needle = filters.search.toLowerCase();
    const matchingDepts = visibleDepartments.filter((d) => d.toLowerCase().includes(needle));
    if (matchingDepts.length > 0 && !EXCEL_TEMPLATE_COLUMNS.some((c) => c.label.toLowerCase().includes(needle))) {
      visibleDepartments = matchingDepts;
    }
  }

  // Build rounded rows and exact cross-footing column & grand totals
  const columnTotals = {};
  for (const col of EXCEL_TEMPLATE_COLUMNS) {
    columnTotals[col.key] = 0;
  }

  const rows = visibleDepartments.map((dept) => {
    const rawBucket = cellAccum.get(dept) || {};
    const values = {};
    let rowTotal = 0;

    for (const col of EXCEL_TEMPLATE_COLUMNS) {
      const v = round2(rawBucket[col.key] || 0);
      values[col.key] = v;
      rowTotal = round2(rowTotal + v);
      columnTotals[col.key] = round2(columnTotals[col.key] + v);
    }

    return {
      departmentName: dept,
      values,
      grandTotal: rowTotal
    };
  });

  const overallGrandTotal = round2(
    EXCEL_TEMPLATE_COLUMNS.reduce((s, col) => s + Number(columnTotals[col.key] || 0), 0)
  );

  const unavailableCategories = EXCEL_TEMPLATE_COLUMNS.filter((c) => !c.tracked).map((c) => ({
    key: c.key,
    label: c.label,
    reason: c.sourceNote
  }));

  return {
    success: true,
    reportType: 'resource-utilization',
    scope: scope.scopeLevel,
    rolePopulation: filters.includeLeads ? 'artists_and_leads' : 'artists_only',
    window: availWindow,
    pagination: {
      page: 1,
      pageSize: Math.max(pagination?.pageSize || 50, rows.length || 50),
      totalRecords: rows.length,
      totalPages: 1
    },
    aggregationLabel: 'Sum of Daily',
    columns: EXCEL_TEMPLATE_COLUMNS,
    rows,
    grandTotal: {
      values: columnTotals,
      grandTotal: overallGrandTotal
    },
    unavailableCategories,
    unmappedProjects: Array.from(unmappedProjectsMap.values())
  };
}

module.exports = {
  getResourceUtilizationReport,
  EXCEL_DEPARTMENTS,
  EXCEL_TEMPLATE_COLUMNS
};
