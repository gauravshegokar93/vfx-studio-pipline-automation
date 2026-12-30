const { sql } = require('../config/db');
const {
  hasLeaveFeatureSchema,
  getWeeklyOffConfig,
  getPublishedHolidaysInRange,
  buildHolidayHalfMap,
  calculateEffectiveWorkingDays,
  computeDeduplicatedApprovedLeaveDays
} = require('../services/leaveHolidayService');

const BID_HOURS = 8.0;
const QUERY_TIMEOUT_MS = parseInt(process.env.REPORT_QUERY_TIMEOUT_MS || '30000', 10);

const STUDIO_MANAGEMENT_ROLES = ['Super Admin', 'Admin', 'Production Head', 'Project Manager'];
const TEAM_LEAD_ROLES = ['Team Lead', 'Lead', 'Department Supervisor'];
const ARTIST_ROLES = ['Artist', 'QC Artist'];

// Production Artist role filter (55 active Artists in VFX_ERP) vs Leads+Artists (61)
const ARTIST_ONLY_ROLE_WHERE =
  "(r.RoleName IN ('Artist', 'QC Artist') AND ISNULL(r.RoleName, '') <> 'Super Admin' AND ISNULL(u.RoleId, 0) <> 1)";

const TRACKED_RESOURCE_ROLE_WHERE =
  "(r.RoleName IN ('Artist', 'QC Artist', 'Team Lead', 'Lead') AND ISNULL(r.RoleName, '') <> 'Super Admin' AND ISNULL(u.RoleId, 0) <> 1)";

class ReportHttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'ReportHttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function createTimedRequest(poolOrTx) {
  const req = new sql.Request(poolOrTx);
  req.timeout = QUERY_TIMEOUT_MS;
  return req;
}

function round2(n) {
  const num = Number(n || 0);
  return Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
}

function calcPctOrNull(numerator, denominator) {
  const num = Number(numerator || 0);
  const den = Number(denominator || 0);
  if (!Number.isFinite(den) || den <= 0) return null;
  return round2((num / den) * 100.0);
}

function TIMELOG_HOURS_SQL(alias = 'tl') {
  return `
    CASE
      WHEN ${alias}.EndTime IS NOT NULL THEN ISNULL(${alias}.HoursWorked, 0)
      ELSE CASE WHEN DATEDIFF(SECOND, ${alias}.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, ${alias}.StartTime, GETDATE()) / 3600.0 ELSE 0 END
    END
  `;
}

function BREAK_IDLE_SECONDS_SQL(alias = 'ws') {
  return `
    CASE
      WHEN ${alias}.EndTime IS NOT NULL THEN ISNULL(${alias}.DurationSeconds, CASE WHEN DATEDIFF(SECOND, ${alias}.StartTime, ${alias}.EndTime) > 0 THEN DATEDIFF(SECOND, ${alias}.StartTime, ${alias}.EndTime) ELSE 0 END)
      ELSE CASE WHEN DATEDIFF(SECOND, ${alias}.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, ${alias}.StartTime, GETDATE()) ELSE 0 END
    END
  `;
}

function buildTrainingStatusObject() {
  return {
    tracked: false,
    status: 'NOT_TRACKED',
    hours: null,
    bids: null,
    note: 'Training is kept separate; no Training project or table exists in VFX_ERP.'
  };
}

// Strict YYYY-MM-DD UTC date arithmetic (avoids DST/timezone shifts on DATE columns)
function isValidYmd(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(str || '').trim())) return false;
  const [y, m, d] = String(str).trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function ymdToUtcMs(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcMsToYmd(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTodayYmdLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeDateYmd(val) {
  if (!val) return null;
  if (typeof val === 'string') {
    const m = val.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m && isValidYmd(m[1])) return m[1];
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return null;
}

/**
 * Count Monday-Saturday working days (excluding Sunday = UTC day 0) in [startYmd, endYmd].
 */
function countWorkingDaysMonSat(startYmd, endYmd) {
  if (!startYmd || !endYmd) return 0;
  let cur = ymdToUtcMs(startYmd);
  const end = ymdToUtcMs(endYmd);
  if (cur > end) return 0;
  let count = 0;
  const ONE_DAY = 86400000;
  while (cur <= end) {
    const dow = new Date(cur).getUTCDay();
    if (dow !== 0) count += 1; // Mon(1)..Sat(6) working; Sun(0) off
    cur += ONE_DAY;
  }
  return count;
}

/**
 * Enumerate distinct Monday-Saturday YMD strings inside an interval [fromYmd, toYmd]
 * clipped to [boundStartYmd, boundEndYmd].
 */
function addMonSatDatesInRange(targetSet, fromYmd, toYmd, boundStartYmd, boundEndYmd) {
  const sMs = Math.max(ymdToUtcMs(fromYmd), ymdToUtcMs(boundStartYmd));
  const eMs = Math.min(ymdToUtcMs(toYmd), ymdToUtcMs(boundEndYmd));
  if (sMs > eMs) return;
  const ONE_DAY = 86400000;
  for (let cur = sMs; cur <= eMs; cur += ONE_DAY) {
    if (new Date(cur).getUTCDay() !== 0) {
      targetSet.add(utcMsToYmd(cur));
    }
  }
}

function parsePositiveIntOrNull(val, paramName) {
  if (val === undefined || val === null || val === '' || val === 'all') return null;
  const str = String(val).trim();
  if (!/^\d+$/.test(str)) {
    throw new ReportHttpError(400, 'INVALID_FILTER', `Invalid ${paramName} parameter: must be a positive integer or "all".`);
  }
  const n = parseInt(str, 10);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new ReportHttpError(400, 'INVALID_FILTER', `Invalid ${paramName} parameter: must be greater than zero.`);
  }
  return n;
}

function parseAndValidateFilters(query = {}, options = {}) {
  const {
    defaultDateRange = 'all',
    defaultToCurrentMonth = false,
    defaultPeriodType = 'daily'
  } = options;

  const projectId = parsePositiveIntOrNull(query.projectId, 'projectId');
  const departmentId = parsePositiveIntOrNull(query.departmentId, 'departmentId');
  const stageId = parsePositiveIntOrNull(query.stageId, 'stageId');
  const sequenceId = parsePositiveIntOrNull(query.sequenceId, 'sequenceId');
  const artistId = parsePositiveIntOrNull(query.artistId, 'artistId');
  const leadId = parsePositiveIntOrNull(query.leadId, 'leadId');
  const importBatchId = parsePositiveIntOrNull(query.importBatchId, 'importBatchId');

  let statusId = null;
  let unassignedOnly = false;
  if (query.statusId !== undefined && query.statusId !== null && query.statusId !== '' && query.statusId !== 'all') {
    if (String(query.statusId).toLowerCase() === 'unassigned') {
      unassignedOnly = true;
    } else {
      statusId = parsePositiveIntOrNull(query.statusId, 'statusId');
      if (statusId < 1 || statusId > 5) {
        throw new ReportHttpError(400, 'INVALID_FILTER', 'Invalid statusId: must be between 1 and 5 or "unassigned".');
      }
    }
  }

  let month = null;
  let year = null;
  if (query.month !== undefined && query.month !== null && query.month !== '' && query.month !== 'all') {
    month = parsePositiveIntOrNull(query.month, 'month');
    if (month < 1 || month > 12) {
      throw new ReportHttpError(400, 'INVALID_FILTER', 'Invalid month parameter: must be 1..12.');
    }
  }
  if (query.year !== undefined && query.year !== null && query.year !== '' && query.year !== 'all') {
    year = parsePositiveIntOrNull(query.year, 'year');
    if (year < 2000 || year > 2100) {
      throw new ReportHttpError(400, 'INVALID_FILTER', 'Invalid year parameter: must be 2000..2100.');
    }
  }
  if ((month !== null && year === null) || (year !== null && month === null)) {
    if (year === null && month !== null) {
      year = new Date().getFullYear();
    }
  }

  const allowedRanges = ['all', 'today', 'this_week', 'this_month', 'last_month', 'custom', 'month'];
  let dateRange = query.dateRange ? String(query.dateRange).trim().toLowerCase() : defaultDateRange;
  if (!allowedRanges.includes(dateRange)) {
    throw new ReportHttpError(400, 'INVALID_FILTER', `Invalid dateRange parameter: ${dateRange}`);
  }

  const allowedPeriodTypes = ['daily', 'weekly', 'monthly'];
  const periodType = query.periodType ? String(query.periodType).trim().toLowerCase() : defaultPeriodType;
  if (!allowedPeriodTypes.includes(periodType)) {
    throw new ReportHttpError(400, 'INVALID_FILTER', `Invalid periodType parameter: ${periodType}. Expected daily, weekly, or monthly.`);
  }

  const allowedAvailModes = ['mtd', 'full_month'];
  const availabilityMode = query.availabilityMode ? String(query.availabilityMode).trim().toLowerCase() : 'mtd';
  if (!allowedAvailModes.includes(availabilityMode)) {
    throw new ReportHttpError(400, 'INVALID_FILTER', `Invalid availabilityMode parameter: ${availabilityMode}. Expected mtd or full_month.`);
  }

  const todayYmd = getTodayYmdLocal();
  let asOfDate = todayYmd;
  if (query.asOfDate !== undefined && query.asOfDate !== null && query.asOfDate !== '') {
    const aod = String(query.asOfDate).trim();
    if (!isValidYmd(aod)) {
      throw new ReportHttpError(400, 'INVALID_FILTER', 'Invalid asOfDate format. Expected YYYY-MM-DD.');
    }
    asOfDate = aod;
  }

  let includeLeads = false;
  if (query.includeLeads !== undefined && query.includeLeads !== null && query.includeLeads !== '') {
    const il = String(query.includeLeads).trim().toLowerCase();
    if (['true', '1'].includes(il)) includeLeads = true;
    else if (['false', '0'].includes(il)) includeLeads = false;
    else throw new ReportHttpError(400, 'INVALID_FILTER', 'Invalid includeLeads parameter: expected true or false.');
  }

  let startDate = null;
  let endDate = null;

  const hasExplicitCustomDates = Boolean(query.startDate || query.endDate);
  if (hasExplicitCustomDates) {
    if (!query.startDate || !query.endDate) {
      throw new ReportHttpError(400, 'INVALID_FILTER', 'Both startDate and endDate (YYYY-MM-DD) are required when filtering custom dates.');
    }
    const s = String(query.startDate).trim();
    const e = String(query.endDate).trim();
    if (!isValidYmd(s) || !isValidYmd(e)) {
      throw new ReportHttpError(400, 'INVALID_FILTER', 'Invalid startDate or endDate format. Expected YYYY-MM-DD.');
    }
    if (s > e) {
      throw new ReportHttpError(400, 'INVALID_FILTER', 'startDate cannot be greater than endDate.');
    }
    startDate = s;
    endDate = e;
    dateRange = 'custom';
  } else if (month !== null && year !== null) {
    const mm = String(month).padStart(2, '0');
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    startDate = `${year}-${mm}-01`;
    endDate = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;
    dateRange = 'month';
  } else if (dateRange === 'all' && year !== null && month === null) {
    startDate = `${year}-01-01`;
    endDate = `${year}-12-31`;
    dateRange = 'custom';
  } else if (dateRange !== 'all') {
    const todayYmd = getTodayYmdLocal();
    const [ty, tm, td] = todayYmd.split('-').map(Number);
    if (dateRange === 'today') {
      startDate = todayYmd;
      endDate = todayYmd;
    } else if (dateRange === 'this_week') {
      const dt = new Date(Date.UTC(ty, tm - 1, td));
      const dow = dt.getUTCDay();
      const diffToMon = dow === 0 ? -6 : 1 - dow;
      const monMs = dt.getTime() + diffToMon * 86400000;
      const satMs = monMs + 5 * 86400000; // Mon-Sat week
      startDate = utcMsToYmd(monMs);
      endDate = utcMsToYmd(satMs);
    } else if (dateRange === 'this_month') {
      const mm = String(tm).padStart(2, '0');
      const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
      startDate = `${ty}-${mm}-01`;
      endDate = `${ty}-${mm}-${String(lastDay).padStart(2, '0')}`;
      month = tm;
      year = ty;
    } else if (dateRange === 'last_month') {
      const prevYear = tm === 1 ? ty - 1 : ty;
      const prevMonth = tm === 1 ? 12 : tm - 1;
      const mm = String(prevMonth).padStart(2, '0');
      const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
      startDate = `${prevYear}-${mm}-01`;
      endDate = `${prevYear}-${mm}-${String(lastDay).padStart(2, '0')}`;
      month = prevMonth;
      year = prevYear;
    }
  } else if (defaultToCurrentMonth) {
    const todayYmd = getTodayYmdLocal();
    const [ty, tm] = todayYmd.split('-').map(Number);
    const mm = String(tm).padStart(2, '0');
    const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
    startDate = `${ty}-${mm}-01`;
    endDate = `${ty}-${mm}-${String(lastDay).padStart(2, '0')}`;
    month = tm;
    year = ty;
    dateRange = 'this_month';
  }

  const search = query.search ? String(query.search).trim().slice(0, 120) : '';
  const shotCode = query.shotCode ? String(query.shotCode).trim().slice(0, 120) : '';
  const batch = query.batch && query.batch !== 'all' ? String(query.batch).trim().slice(0, 120) : '';

  return {
    projectId,
    departmentId,
    stageId,
    sequenceId,
    artistId,
    leadId,
    statusId,
    unassignedOnly,
    importBatchId,
    month,
    year,
    dateRange,
    periodType,
    availabilityMode,
    asOfDate,
    includeLeads,
    startDate,
    endDate,
    hasDateFilter: Boolean(startDate && endDate),
    search,
    shotCode,
    batch
  };
}

function normalizePagination(query = {}, defaultPageSize = 50, maxPageSize = 200) {
  let page = 1;
  let pageSize = defaultPageSize;

  if (query.page !== undefined && query.page !== null && query.page !== '') {
    const p = parseInt(String(query.page), 10);
    if (isNaN(p) || p < 1) {
      throw new ReportHttpError(400, 'INVALID_PAGINATION', 'page must be a positive integer >= 1.');
    }
    page = p;
  }

  if (query.pageSize !== undefined && query.pageSize !== null && query.pageSize !== '') {
    const ps = parseInt(String(query.pageSize), 10);
    if (isNaN(ps) || ps < 1 || ps > maxPageSize) {
      throw new ReportHttpError(400, 'INVALID_PAGINATION', `pageSize must be between 1 and ${maxPageSize}.`);
    }
    pageSize = ps;
  }

  return {
    page,
    pageSize,
    offset: (page - 1) * pageSize
  };
}

/**
 * Resolve trusted RBAC scope from SQL Server for the authenticated user.
 * Never trusts frontend-supplied role/department claims without checking UserMaster & RoleMaster.
 */
async function resolveResourceReportScope(pool, reqUser, requestedFilters = {}) {
  if (!reqUser || !reqUser.userId) {
    throw new ReportHttpError(401, 'UNAUTHORIZED', 'Authentication required.');
  }

  const req = createTimedRequest(pool);
  req.input('UserId', sql.BigInt, reqUser.userId);
  const userRes = await req.query(`
    SELECT
      u.UserId,
      u.FullName,
      u.IsActive,
      u.RoleId,
      u.HomeDepartmentId,
      r.RoleName,
      d.DepartmentName,
      w.StageId AS MappedStageId,
      CASE WHEN EXISTS (
        SELECT 1 FROM PermissionMaster pm
        LEFT JOIN RolePermission rp ON rp.PermissionId = pm.PermissionId AND rp.RoleId = u.RoleId AND rp.IsActive = 1
        LEFT JOIN UserPermission up ON up.PermissionId = pm.PermissionId AND up.UserId = u.UserId AND up.IsActive = 1
        WHERE pm.PermissionName = 'reports.view' AND pm.IsActive = 1
          AND (up.IsGrant = 1 OR (up.UserPermissionId IS NULL AND rp.RolePermissionId IS NOT NULL))
      ) THEN 1 ELSE 0 END AS HasReportsViewPerm
    FROM UserMaster u
    LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    LEFT JOIN WorkflowStageMaster w ON LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
    WHERE u.UserId = @UserId
  `);

  const dbUser = userRes.recordset?.[0];
  if (!dbUser || !Boolean(dbUser.IsActive)) {
    throw new ReportHttpError(403, 'FORBIDDEN', 'Account is inactive or not found.');
  }

  const roleName = String(dbUser.RoleName || '').trim();
  const isStudioMgmt = STUDIO_MANAGEMENT_ROLES.includes(roleName);
  const isLead = TEAM_LEAD_ROLES.includes(roleName);
  const isArtist = ARTIST_ROLES.includes(roleName);

  // Sync stageId / departmentId consistency for studio filters if requested
  if (isStudioMgmt) {
    let resolvedStageId = requestedFilters.stageId || null;
    let resolvedDeptId = requestedFilters.departmentId || null;
    if (resolvedDeptId && !resolvedStageId) {
      const mReq = createTimedRequest(pool);
      mReq.input('DeptId', sql.BigInt, resolvedDeptId);
      const mRes = await mReq.query(`
        SELECT w.StageId FROM DepartmentMaster d
        LEFT JOIN WorkflowStageMaster w ON LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
        WHERE d.DepartmentId = @DeptId
      `);
      resolvedStageId = mRes.recordset?.[0]?.StageId ? Number(mRes.recordset[0].StageId) : null;
    } else if (resolvedStageId && !resolvedDeptId) {
      const mReq = createTimedRequest(pool);
      mReq.input('StageId', sql.BigInt, resolvedStageId);
      const mRes = await mReq.query(`
        SELECT TOP 1 d.DepartmentId FROM WorkflowStageMaster w
        LEFT JOIN DepartmentMaster d ON LOWER(LTRIM(RTRIM(d.DepartmentName))) = LOWER(LTRIM(RTRIM(w.StageName))) AND d.IsActive = 1
        WHERE w.StageId = @StageId
      `);
      resolvedDeptId = mRes.recordset?.[0]?.DepartmentId ? Number(mRes.recordset[0].DepartmentId) : null;
    }

    return {
      scopeLevel: 'studio',
      userId: Number(dbUser.UserId),
      roleName,
      departmentId: resolvedDeptId,
      stageId: resolvedStageId,
      artistId: requestedFilters.artistId || null,
      departmentName: 'All Departments'
    };
  }

  if (isLead) {
    const ownDeptId = dbUser.HomeDepartmentId ? Number(dbUser.HomeDepartmentId) : null;
    const ownStageId = dbUser.MappedStageId ? Number(dbUser.MappedStageId) : null;
    if (!ownDeptId || !ownStageId) {
      throw new ReportHttpError(403, 'FORBIDDEN', 'Team Lead has no department mapped for resource reporting.');
    }

    if (requestedFilters.departmentId && requestedFilters.departmentId !== ownDeptId) {
      throw new ReportHttpError(403, 'FORBIDDEN', `Forbidden: Team Leads can only access reports for ${dbUser.DepartmentName} department.`);
    }
    if (requestedFilters.stageId && requestedFilters.stageId !== ownStageId) {
      throw new ReportHttpError(403, 'FORBIDDEN', `Forbidden: Team Leads can only access pipeline stage reports for ${dbUser.DepartmentName}.`);
    }
    if (requestedFilters.artistId) {
      const chkReq = createTimedRequest(pool);
      chkReq.input('TargetArtistId', sql.BigInt, requestedFilters.artistId);
      const chkRes = await chkReq.query('SELECT HomeDepartmentId FROM UserMaster WHERE UserId = @TargetArtistId');
      const targetDept = chkRes.recordset?.[0]?.HomeDepartmentId ? Number(chkRes.recordset[0].HomeDepartmentId) : null;
      if (targetDept !== ownDeptId) {
        throw new ReportHttpError(403, 'FORBIDDEN', 'Forbidden: Requested artist is outside your authorized department.');
      }
    }

    return {
      scopeLevel: 'department',
      userId: Number(dbUser.UserId),
      roleName,
      departmentId: ownDeptId,
      stageId: ownStageId,
      artistId: requestedFilters.artistId || null,
      departmentName: dbUser.DepartmentName || 'Department'
    };
  }

  if (isArtist) {
    throw new ReportHttpError(403, 'FORBIDDEN', 'Forbidden: Artist accounts do not have permission to access Reports.');
  }

  // Fallback for any other custom role: require explicit reports.view permission
  if (Number(dbUser.HasReportsViewPerm) === 1) {
    return {
      scopeLevel: 'studio',
      userId: Number(dbUser.UserId),
      roleName,
      departmentId: requestedFilters.departmentId || null,
      stageId: requestedFilters.stageId || null,
      artistId: requestedFilters.artistId || null,
      departmentName: 'Authorized'
    };
  }

  throw new ReportHttpError(403, 'FORBIDDEN', 'Forbidden: Role does not have permission to access resource reports.');
}

/**
 * Determine effective calendar window for Daily Availability calculation.
 * Clearly separates:
 *   - 'mtd': caps end date at asOfDate so historical actuals never mix with future calendar days
 *   - 'full_month': evaluates full selected calendar period (with explicit future-capacity flag)
 */
async function resolveAvailabilityWindow(pool, filters) {
  const mode = filters.availabilityMode || 'mtd';
  const asOfDate = filters.asOfDate || getTodayYmdLocal();

  if (filters.hasDateFilter && filters.startDate && filters.endDate) {
    const periodStart = filters.startDate;
    const periodEnd = filters.endDate;
    const cappedEnd = mode === 'mtd' && periodEnd > asOfDate ? asOfDate : periodEnd;
    const availStart = periodStart;
    const availEnd = cappedEnd;
    const isTruncatedToMtd = mode === 'mtd' && periodEnd > asOfDate;
    const includesFutureDays = availEnd > asOfDate;
    return {
      periodStart,
      periodEnd,
      availStart,
      availEnd,
      availabilityMode: mode,
      asOfDate,
      isTruncatedToMtd,
      includesFutureDays,
      isExplicitRange: true
    };
  }

  const req = createTimedRequest(pool);
  const res = await req.query(`
    SELECT
      CONVERT(VARCHAR(10), MIN(MinDate), 120) AS FirstDate,
      CONVERT(VARCHAR(10), CASE WHEN MAX(MaxDate) > CAST(GETDATE() AS DATE) THEN CAST(GETDATE() AS DATE) ELSE ISNULL(MAX(MaxDate), CAST(GETDATE() AS DATE)) END, 120) AS LastDate
    FROM (
      SELECT MIN(WorkDate) AS MinDate, MAX(WorkDate) AS MaxDate FROM TimeLog
      UNION ALL
      SELECT MIN(CAST(AssignedDate AS DATE)) AS MinDate, MAX(CAST(AssignedDate AS DATE)) AS MaxDate FROM TaskAssignment
    ) u
  `);

  const todayYmd = asOfDate || getTodayYmdLocal();
  const row = res.recordset?.[0] || {};
  const availStart = normalizeDateYmd(row.FirstDate) || `${todayYmd.slice(0, 7)}-01`;
  let availEnd = normalizeDateYmd(row.LastDate) || todayYmd;
  if (mode === 'mtd' && availEnd > asOfDate) availEnd = asOfDate;
  if (availEnd < availStart) availEnd = availStart;

  return {
    periodStart: availStart,
    periodEnd: availEnd,
    availStart,
    availEnd,
    availabilityMode: mode,
    asOfDate,
    isTruncatedToMtd: false,
    includesFutureDays: availEnd > asOfDate,
    isExplicitRange: false
  };
}

/**
 * Compute per-artist and per-department Daily Availability using:
 *   Mon-Sat working week (Sun excluded), JoiningDate check, and deduplicated Approved LeaveRequest days.
 * Defaults to Artists only (55 active Artists in VFX_ERP) unless includeLeads is true.
 */
async function computeArtistAvailabilityMap(pool, { availStart, availEnd, departmentId = null, artistId = null, leadId = null, includeLeads = false }) {
  const empReq = createTimedRequest(pool);
  if (departmentId) empReq.input('DepartmentId', sql.BigInt, departmentId);
  if (artistId) empReq.input('ArtistId', sql.BigInt, artistId);
  if (leadId) empReq.input('LeadId', sql.BigInt, leadId);

  const roleFilter = (includeLeads || artistId) ? TRACKED_RESOURCE_ROLE_WHERE : ARTIST_ONLY_ROLE_WHERE;
  const where = ['u.IsActive = 1', roleFilter];
  if (departmentId) where.push('u.HomeDepartmentId = @DepartmentId');
  if (artistId) where.push('u.UserId = @ArtistId');
  if (leadId) {
    where.push(`(u.ReportingManagerId = @LeadId OR EXISTS (SELECT 1 FROM TaskAssignment ta_ld WHERE ta_ld.UserID = u.UserId AND ta_ld.AssignedBy = @LeadId))`);
  }

  const empRes = await empReq.query(`
    SELECT
      u.UserId AS userId,
      u.EmployeeCode AS employeeCode,
      u.FullName AS fullName,
      r.RoleName AS roleName,
      u.HomeDepartmentId AS departmentId,
      ISNULL(d.DepartmentName, 'Unassigned') AS departmentName,
      w.StageId AS stageId,
      CONVERT(VARCHAR(10), u.JoiningDate, 120) AS joiningDate,
      u.ReportingManagerId AS reportingManagerId,
      rm.FullName AS reportingManagerName,
      (
        SELECT TOP 1 ab_u.FullName
        FROM TaskAssignment ta_l
        JOIN UserMaster ab_u ON ta_l.AssignedBy = ab_u.UserId
        JOIN RoleMaster ab_r ON ab_u.RoleId = ab_r.RoleId
        WHERE ta_l.UserID = u.UserId AND ab_r.RoleName IN ('Team Lead', 'Lead', 'Department Supervisor')
        ORDER BY ta_l.AssignmentID DESC
      ) AS recentAssigningLeadName,
      (
        SELECT TOP 1 ta_l.AssignedBy
        FROM TaskAssignment ta_l
        JOIN UserMaster ab_u ON ta_l.AssignedBy = ab_u.UserId
        JOIN RoleMaster ab_r ON ab_u.RoleId = ab_r.RoleId
        WHERE ta_l.UserID = u.UserId AND ab_r.RoleName IN ('Team Lead', 'Lead', 'Department Supervisor')
        ORDER BY ta_l.AssignmentID DESC
      ) AS recentAssigningLeadId
    FROM UserMaster u
    JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    LEFT JOIN WorkflowStageMaster w ON LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
    LEFT JOIN UserMaster rm ON u.ReportingManagerId = rm.UserId
    WHERE ${where.join(' AND ')}
    ORDER BY d.DepartmentName ASC, u.FullName ASC
  `);

  const leaveSchema = await hasLeaveFeatureSchema(pool);
  const weeklyOff = await getWeeklyOffConfig(pool);
  const holidays = await getPublishedHolidaysInRange(pool, availStart, availEnd);
  const holidayHalfMap = buildHolidayHalfMap(holidays, availStart, availEnd, weeklyOff.weeklyOffSet);
  const studioWorkingDays = calculateEffectiveWorkingDays(availStart, availEnd, holidayHalfMap, weeklyOff.weeklyOffSet);

  const leaveReq = createTimedRequest(pool);
  leaveReq.input('AvailStart', sql.Date, availStart);
  leaveReq.input('AvailEnd', sql.Date, availEnd);
  if (artistId) leaveReq.input('ArtistId', sql.BigInt, artistId);

  const leaveRes = await leaveReq.query(`
    SELECT
      lr.LeaveId AS leaveId,
      lr.UserId AS userId,
      lr.LeaveType AS leaveType,
      ${leaveSchema.hasDayPortion ? "ISNULL(lr.DayPortion, 'FULL_DAY')" : "'FULL_DAY'"} AS dayPortion,
      CONVERT(VARCHAR(10), lr.FromDate, 120) AS fromDate,
      CONVERT(VARCHAR(10), lr.ToDate, 120) AS toDate
    FROM LeaveRequest lr
    WHERE lr.IsDeleted = 0
      AND lr.Status = 'Approved'
      AND lr.FromDate <= @AvailEnd
      AND lr.ToDate >= @AvailStart
      ${artistId ? 'AND lr.UserId = @ArtistId' : ''}
  `);

  const leavesByUser = new Map();
  for (const row of leaveRes.recordset || []) {
    const uid = Number(row.userId);
    if (!leavesByUser.has(uid)) leavesByUser.set(uid, []);
    leavesByUser.get(uid).push(row);
  }

  const artistMap = new Map();
  const deptAvailabilityMap = new Map();
  const dateDeptLeaveMap = new Map(); // key: `${ymd}|${stageId || deptName}` -> leave days sum

  for (const emp of empRes.recordset || []) {
    const uid = Number(emp.userId);
    const joinYmd = normalizeDateYmd(emp.joiningDate);
    const effStart = joinYmd && joinYmd > availStart ? joinYmd : availStart;

    const workingDays = effStart <= availEnd
      ? calculateEffectiveWorkingDays(effStart, availEnd, holidayHalfMap, weeklyOff.weeklyOffSet)
      : 0;

    // Deduplicate overlapping approved leave halves (working days inside [effStart, availEnd], excluding Published Studio Holidays)
    let approvedLeaveDays = 0;
    const leaveDateSet = new Set();
    const leaveDayWeightMap = new Map();
    if (effStart <= availEnd) {
      const calc = computeDeduplicatedApprovedLeaveDays(
        leavesByUser.get(uid) || [],
        holidayHalfMap,
        effStart,
        availEnd,
        weeklyOff.weeklyOffSet
      );
      approvedLeaveDays = calc.leaveDays;
      for (const [lvYmd, slot] of calc.dayMap.entries()) {
        const w = (slot.firstHalf ? 0.5 : 0) + (slot.secondHalf ? 0.5 : 0);
        if (w > 0) {
          leaveDateSet.add(lvYmd);
          leaveDayWeightMap.set(lvYmd, w);
        }
      }
    }

    const netAvailabilityDays = Math.max(0, round2(workingDays - approvedLeaveDays));
    const dailyAvailabilityBid = round2(netAvailabilityDays * 1.0);
    const leadName = emp.reportingManagerName || emp.recentAssigningLeadName || null;
    const resolvedLeadId = emp.reportingManagerId
      ? Number(emp.reportingManagerId)
      : (emp.recentAssigningLeadId ? Number(emp.recentAssigningLeadId) : null);

    const info = {
      userId: uid,
      employeeCode: emp.employeeCode || '-',
      artistName: emp.fullName,
      roleName: emp.roleName,
      departmentId: emp.departmentId ? Number(emp.departmentId) : null,
      departmentName: emp.departmentName,
      stageId: emp.stageId ? Number(emp.stageId) : null,
      joiningDate: joinYmd,
      leadId: resolvedLeadId,
      leadName,
      leadSource: emp.reportingManagerId ? 'ReportingManagerId' : (resolvedLeadId ? 'TaskAssignment.AssignedBy' : null),
      workingDays,
      approvedLeaveDays,
      netAvailabilityDays,
      dailyAvailabilityBid,
      leaveDates: leaveDateSet
    };

    artistMap.set(uid, info);

    const deptKey = emp.stageId ? `stage:${emp.stageId}` : `dept:${emp.departmentName}`;
    if (!deptAvailabilityMap.has(deptKey)) {
      deptAvailabilityMap.set(deptKey, {
        departmentId: info.departmentId,
        departmentName: info.departmentName,
        stageId: info.stageId,
        artistCount: 0,
        workingDays: 0,
        approvedLeaveDays: 0,
        dailyAvailabilityBid: 0
      });
    }
    const dEntry = deptAvailabilityMap.get(deptKey);
    dEntry.artistCount += 1;
    dEntry.workingDays += workingDays;
    dEntry.approvedLeaveDays += approvedLeaveDays;
    dEntry.dailyAvailabilityBid = round2(dEntry.dailyAvailabilityBid + dailyAvailabilityBid);

    for (const [lvYmd, weight] of leaveDayWeightMap.entries()) {
      const k = `${lvYmd}|${emp.stageId || emp.departmentName}`;
      dateDeptLeaveMap.set(k, round2((dateDeptLeaveMap.get(k) || 0) + weight));
    }
  }

  return {
    availStart,
    availEnd,
    studioWorkingDays,
    weeklyOffDays: weeklyOff.weeklyOffDays,
    artistMap,
    deptAvailabilityMap,
    dateDeptLeaveMap
  };
}

/**
 * Shared filter metadata endpoint payload scoped to caller permissions.
 */
async function getFilterOptions(pool, scope) {
  const projReq = createTimedRequest(pool);
  const projRes = await projReq.query(`
    SELECT ProjectId AS id, ProjectCode AS projectCode, ProjectName AS projectName
    FROM ProjectMaster ORDER BY ProjectName ASC
  `);

  const seqReq = createTimedRequest(pool);
  const seqRes = await seqReq.query(`
    SELECT seq.SequenceId AS id, seq.SequenceCode AS sequenceCode, r.ProjectId AS projectId
    FROM SequenceMaster seq
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    ORDER BY seq.SequenceCode ASC
  `);

  const deptReq = createTimedRequest(pool);
  const deptWhere = ['d.IsActive = 1'];
  if (scope.scopeLevel !== 'studio' && scope.departmentId) {
    deptReq.input('ScopeDeptId', sql.BigInt, scope.departmentId);
    deptWhere.push('d.DepartmentId = @ScopeDeptId');
  }
  const deptRes = await deptReq.query(`
    SELECT d.DepartmentId AS id, d.DepartmentName AS departmentName, w.StageId AS stageId
    FROM DepartmentMaster d
    LEFT JOIN WorkflowStageMaster w ON LOWER(LTRIM(RTRIM(w.StageName))) = LOWER(LTRIM(RTRIM(d.DepartmentName)))
    WHERE ${deptWhere.join(' AND ')}
    ORDER BY ISNULL(d.DisplayOrder, 999), d.DepartmentName
  `);

  const artReq = createTimedRequest(pool);
  const artWhere = ['u.IsActive = 1', ARTIST_ONLY_ROLE_WHERE];
  if (scope.scopeLevel === 'department' && scope.departmentId) {
    artReq.input('ScopeDeptId', sql.BigInt, scope.departmentId);
    artWhere.push('u.HomeDepartmentId = @ScopeDeptId');
  } else if (scope.scopeLevel === 'self') {
    artReq.input('ScopeArtistId', sql.BigInt, scope.artistId);
    artWhere.push('u.UserId = @ScopeArtistId');
  }
  const artRes = await artReq.query(`
    SELECT u.UserId AS id, u.FullName AS fullName, u.EmployeeCode AS employeeCode, d.DepartmentName AS departmentName
    FROM UserMaster u
    JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    WHERE ${artWhere.join(' AND ')}
    ORDER BY u.FullName ASC
  `);

  const leadReq = createTimedRequest(pool);
  const leadWhere = ["u.IsActive = 1", "r.RoleName IN ('Team Lead', 'Lead', 'Department Supervisor')"];
  if (scope.scopeLevel !== 'studio' && scope.departmentId) {
    leadReq.input('ScopeDeptId', sql.BigInt, scope.departmentId);
    leadWhere.push('u.HomeDepartmentId = @ScopeDeptId');
  }
  const leadRes = await leadReq.query(`
    SELECT u.UserId AS id, u.FullName AS fullName, d.DepartmentName AS departmentName
    FROM UserMaster u
    JOIN RoleMaster r ON u.RoleId = r.RoleId
    LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
    WHERE ${leadWhere.join(' AND ')}
    ORDER BY u.FullName ASC
  `);

  const batchReq = createTimedRequest(pool);
  const batchRes = await batchReq.query(`
    SELECT DISTINCT
      ib.ImportBatchID AS importBatchId,
      ib.BatchName AS batchName,
      ib.BatchNo AS batchNo,
      ib.ProjectID AS projectId,
      LTRIM(RTRIM(ibr.Batch)) AS batchCode
    FROM ImportBatchRow ibr
    JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
    WHERE ib.ImportStatus = 'APPROVED'
      AND (ibr.Batch IS NOT NULL AND LTRIM(RTRIM(ibr.Batch)) <> '')
    ORDER BY ib.ImportBatchID DESC
  `);

  const statusReq = createTimedRequest(pool);
  const statusRes = await statusReq.query('SELECT StatusId AS id, StatusName AS name FROM StatusMaster ORDER BY DisplayOrder, StatusId');

  return {
    projects: projRes.recordset || [],
    sequences: seqRes.recordset || [],
    departments: deptRes.recordset || [],
    artists: artRes.recordset || [],
    leads: leadRes.recordset || [],
    batches: batchRes.recordset || [],
    statuses: statusRes.recordset || []
  };
}

module.exports = {
  BID_HOURS,
  QUERY_TIMEOUT_MS,
  STUDIO_MANAGEMENT_ROLES,
  TEAM_LEAD_ROLES,
  ARTIST_ROLES,
  ARTIST_ONLY_ROLE_WHERE,
  TRACKED_RESOURCE_ROLE_WHERE,
  ReportHttpError,
  createTimedRequest,
  round2,
  calcPctOrNull,
  TIMELOG_HOURS_SQL,
  BREAK_IDLE_SECONDS_SQL,
  buildTrainingStatusObject,
  countWorkingDaysMonSat,
  addMonSatDatesInRange,
  parseAndValidateFilters,
  normalizePagination,
  resolveResourceReportScope,
  resolveAvailabilityWindow,
  computeArtistAvailabilityMap,
  getFilterOptions
};
