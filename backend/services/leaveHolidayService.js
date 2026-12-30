const { sql } = require('../config/db');

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const IST_OFFSET_MS = 330 * 60 * 1000;
const ONE_DAY_MS = 86400000;

const VALID_DAY_PORTIONS = ['FULL_DAY', 'FIRST_HALF', 'SECOND_HALF'];
const VALID_HOLIDAY_TYPES = [
  'Studio Holiday',
  'Festival Holiday',
  'National Holiday',
  'Restricted Holiday',
  'Half-Day Event',
];
const DEFAULT_WEEKLY_OFF_SET = new Set([0]);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getTodayYmdIst(nowDate = new Date()) {
  const ist = new Date(nowDate.getTime() + IST_OFFSET_MS);
  return `${ist.getUTCFullYear()}-${pad2(ist.getUTCMonth() + 1)}-${pad2(ist.getUTCDate())}`;
}

function parseIsoDateOnly(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const iso = `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
    return { iso, utcDate: new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate())) };
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const datePart = trimmed.length >= 10 && ISO_DATE_RE.test(trimmed.slice(0, 10))
    ? trimmed.slice(0, 10)
    : trimmed;
  const match = ISO_DATE_RE.exec(datePart);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }
  return { iso: `${match[1]}-${match[2]}-${match[3]}`, utcDate };
}

function utcMsToYmd(ms) {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function normalizeDayPortion(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 'FULL_DAY';
  const s = String(raw).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (s === 'FULL' || s === 'FULL_DAY' || s === 'FULLDAY') return 'FULL_DAY';
  if (s === '1ST_HALF' || s === 'FIRST_HALF' || s === 'FIRSTHALF' || s === 'AM' || s === 'MORNING') return 'FIRST_HALF';
  if (s === '2ND_HALF' || s === 'SECOND_HALF' || s === 'SECONDHALF' || s === 'PM' || s === 'AFTERNOON') return 'SECOND_HALF';
  return null;
}

function formatDayPortionLabel(portion) {
  if (portion === 'FIRST_HALF') return '1st Half';
  if (portion === 'SECOND_HALF') return '2nd Half';
  return 'Full Day';
}

function portionsOverlap(p1, p2) {
  const a = normalizeDayPortion(p1) || 'FULL_DAY';
  const b = normalizeDayPortion(p2) || 'FULL_DAY';
  if (a === 'FULL_DAY' || b === 'FULL_DAY') return true;
  return a === b;
}

function newExecutorRequest(executor) {
  return executor instanceof sql.Transaction ? new sql.Request(executor) : executor.request();
}

async function hasLeaveFeatureSchema(executor) {
  const res = await newExecutorRequest(executor).query(`
    SELECT
      CASE WHEN OBJECT_ID('dbo.StudioHoliday', 'U') IS NOT NULL THEN 1 ELSE 0 END AS hasHolidayTable,
      CASE WHEN OBJECT_ID('dbo.HolidayAuditLog', 'U') IS NOT NULL THEN 1 ELSE 0 END AS hasHolidayAudit,
      CASE WHEN OBJECT_ID('dbo.AttendanceLeaveConflict', 'U') IS NOT NULL THEN 1 ELSE 0 END AS hasConflictTable,
      CASE WHEN COL_LENGTH('dbo.LeaveRequest', 'DayPortion') IS NOT NULL THEN 1 ELSE 0 END AS hasDayPortion,
      CASE WHEN COL_LENGTH('dbo.StudioHoliday', 'HolidayType') IS NOT NULL THEN 1 ELSE 0 END AS hasHolidayType,
      CASE WHEN OBJECT_ID('dbo.StudioWeeklyOffPolicy', 'U') IS NOT NULL THEN 1 ELSE 0 END AS hasWeeklyOffPolicy
  `);
  const row = res.recordset?.[0] || {};
  return {
    hasHolidayTable: Boolean(row.hasHolidayTable),
    hasHolidayAudit: Boolean(row.hasHolidayAudit),
    hasConflictTable: Boolean(row.hasConflictTable),
    hasDayPortion: Boolean(row.hasDayPortion),
    hasHolidayType: Boolean(row.hasHolidayType),
    hasWeeklyOffPolicy: Boolean(row.hasWeeklyOffPolicy),
  };
}

/**
 * Load HR-configurable weekly-off policy from StudioWeeklyOffPolicy.
 * Defaults gracefully to Sunday (DayOfWeek = 0) if table or rows are unavailable.
 */
async function getWeeklyOffConfig(executor) {
  const schema = await hasLeaveFeatureSchema(executor);
  if (!schema.hasWeeklyOffPolicy) {
    return {
      weeklyOffDays: [0],
      weeklyOffSet: new Set([0]),
      dayLabelMap: new Map([[0, 'Weekly Off']]),
      policyRows: DAY_NAMES.map((name, idx) => ({
        dayOfWeek: idx,
        dayName: name,
        isWeeklyOff: idx === 0,
        policyLabel: idx === 0 ? 'Weekly Off' : 'Working Day',
      })),
    };
  }

  const res = await newExecutorRequest(executor).query(`
    SELECT DayOfWeek, DayName, IsWeeklyOff, PolicyLabel, UpdatedDate
    FROM StudioWeeklyOffPolicy
    ORDER BY DayOfWeek ASC
  `);
  const rows = res.recordset || [];
  const offDays = [];
  const offSet = new Set();
  const labelMap = new Map();
  const policyRows = [];

  for (const r of rows) {
    const dow = Number(r.DayOfWeek);
    const isOff = Boolean(r.IsWeeklyOff);
    const label = r.PolicyLabel || (isOff ? 'Weekly Off' : 'Working Day');
    if (isOff) {
      offDays.push(dow);
      offSet.add(dow);
    }
    labelMap.set(dow, label);
    policyRows.push({
      dayOfWeek: dow,
      dayName: r.DayName || DAY_NAMES[dow] || String(dow),
      isWeeklyOff: isOff,
      policyLabel: label,
      updatedDate: r.UpdatedDate || null,
    });
  }

  if (policyRows.length === 0) {
    return {
      weeklyOffDays: [0],
      weeklyOffSet: new Set([0]),
      dayLabelMap: new Map([[0, 'Weekly Off']]),
      policyRows: DAY_NAMES.map((name, idx) => ({
        dayOfWeek: idx,
        dayName: name,
        isWeeklyOff: idx === 0,
        policyLabel: idx === 0 ? 'Weekly Off' : 'Working Day',
      })),
    };
  }

  return {
    weeklyOffDays: offDays,
    weeklyOffSet: offSet,
    dayLabelMap: labelMap,
    policyRows,
  };
}

/**
 * Find next upcoming weekly-off date from referenceYmd (inclusive).
 */
function findNextWeeklyOffOccurrence(referenceYmd, weeklyOffConfig) {
  const start = parseIsoDateOnly(referenceYmd);
  if (!start) return null;
  const offSet = weeklyOffConfig?.weeklyOffSet || DEFAULT_WEEKLY_OFF_SET;
  if (offSet.size === 0) return null;
  for (let i = 0; i < 14; i++) {
    const ms = start.utcDate.getTime() + i * ONE_DAY_MS;
    const dow = new Date(ms).getUTCDay();
    if (offSet.has(dow)) {
      const label = weeklyOffConfig?.dayLabelMap?.get(dow) || 'Weekly Off';
      return {
        date: utcMsToYmd(ms),
        dayOfWeek: dow,
        dayName: DAY_NAMES[dow],
        label: `${DAY_NAMES[dow]} – ${label}`,
      };
    }
  }
  return null;
}

/**
 * Fetch active non-deleted Published Studio Holidays overlapping [startYmd, endYmd].
 */
async function getPublishedHolidaysInRange(executor, startYmd, endYmd) {
  const schema = await hasLeaveFeatureSchema(executor);
  if (!schema.hasHolidayTable) return [];

  const typeCol = schema.hasHolidayType ? "ISNULL(h.HolidayType, 'Studio Holiday') AS HolidayType," : "'Studio Holiday' AS HolidayType,";
  const req = newExecutorRequest(executor);
  req.input('StartDate', sql.Date, startYmd);
  req.input('EndDate', sql.Date, endYmd);
  const res = await req.query(`
    SELECT
      h.HolidayId,
      h.HolidayName,
      ${typeCol}
      h.Description,
      CONVERT(varchar(10), h.StartDate, 23) AS StartDateIso,
      CONVERT(varchar(10), h.EndDate, 23) AS EndDateIso,
      h.DayPortion,
      h.HolidayDays,
      h.Status
    FROM StudioHoliday h
    WHERE h.IsDeleted = 0
      AND h.Status = 'Published'
      AND h.StartDate <= @EndDate
      AND h.EndDate >= @StartDate
    ORDER BY h.StartDate ASC, h.HolidayId ASC
  `);
  return res.recordset || [];
}

/**
 * Build a Map<ymd, { firstHalf: boolean, secondHalf: boolean, holidayNames: string[], items: any[] }>
 * across Mon-Sat dates within [boundStartYmd, boundEndYmd]. Sundays are excluded.
 */
function buildHolidayHalfMap(holidays, boundStartYmd, boundEndYmd, weeklyOffSet = DEFAULT_WEEKLY_OFF_SET) {
  const map = new Map();
  const bStartMs = parseIsoDateOnly(boundStartYmd)?.utcDate.getTime();
  const bEndMs = parseIsoDateOnly(boundEndYmd)?.utcDate.getTime();
  if (bStartMs === undefined || bEndMs === undefined || bStartMs > bEndMs) return map;

  for (const h of holidays || []) {
    if (h.Status !== 'Published') continue;
    const hStart = parseIsoDateOnly(h.StartDateIso || h.StartDate)?.utcDate.getTime();
    const hEnd = parseIsoDateOnly(h.EndDateIso || h.EndDate)?.utcDate.getTime();
    if (hStart === undefined || hEnd === undefined) continue;

    const sMs = Math.max(hStart, bStartMs);
    const eMs = Math.min(hEnd, bEndMs);
    if (sMs > eMs) continue;

    const portion = normalizeDayPortion(h.DayPortion) || 'FULL_DAY';
    for (let cur = sMs; cur <= eMs; cur += ONE_DAY_MS) {
      if (weeklyOffSet.has(new Date(cur).getUTCDay())) continue; // exclude configured weekly off (default Sun)
      const ymd = utcMsToYmd(cur);
      if (!map.has(ymd)) {
        map.set(ymd, { firstHalf: false, secondHalf: false, holidayNames: [], items: [] });
      }
      const entry = map.get(ymd);
      if (portion === 'FULL_DAY' || portion === 'FIRST_HALF') entry.firstHalf = true;
      if (portion === 'FULL_DAY' || portion === 'SECOND_HALF') entry.secondHalf = true;
      if (h.HolidayName && !entry.holidayNames.includes(h.HolidayName)) {
        entry.holidayNames.push(h.HolidayName);
      }
      entry.items.push(h);
    }
  }
  return map;
}

/**
 * Count studio working days in [startYmd, endYmd] excluding configured weekly offs (Sunday default)
 * and Published Studio Holiday halves.
 */
function calculateEffectiveWorkingDays(startYmd, endYmd, holidayHalfMap = new Map(), weeklyOffSet = DEFAULT_WEEKLY_OFF_SET) {
  const sMs = parseIsoDateOnly(startYmd)?.utcDate.getTime();
  const eMs = parseIsoDateOnly(endYmd)?.utcDate.getTime();
  if (sMs === undefined || eMs === undefined || sMs > eMs) return 0;

  let total = 0;
  for (let cur = sMs; cur <= eMs; cur += ONE_DAY_MS) {
    if (weeklyOffSet.has(new Date(cur).getUTCDay())) continue;
    const ymd = utcMsToYmd(cur);
    const hol = holidayHalfMap.get(ymd);
    const dayCap = 1.0 - (hol?.firstHalf ? 0.5 : 0) - (hol?.secondHalf ? 0.5 : 0);
    total += Math.max(0, dayCap);
  }
  return round2(total);
}

/**
 * Calculate effective holiday days across [startYmd, endYmd] excluding configured weekly offs.
 */
function calculateHolidayDuration(startYmd, endYmd, dayPortion = 'FULL_DAY', weeklyOffSet = DEFAULT_WEEKLY_OFF_SET) {
  const sMs = parseIsoDateOnly(startYmd)?.utcDate.getTime();
  const eMs = parseIsoDateOnly(endYmd)?.utcDate.getTime();
  if (sMs === undefined || eMs === undefined || sMs > eMs) return 0;

  const portion = normalizeDayPortion(dayPortion) || 'FULL_DAY';
  let units = 0;
  for (let cur = sMs; cur <= eMs; cur += ONE_DAY_MS) {
    if (weeklyOffSet.has(new Date(cur).getUTCDay())) continue;
    units += portion === 'FULL_DAY' ? 1.0 : 0.5;
  }
  return round2(units);
}

/**
 * Calculate effective leave duration for a single LeaveRequest (Full Day / 1st Half / 2nd Half)
 * excluding configured weekly offs (Sundays default) and Published Studio Holidays.
 */
function calculateEffectiveLeaveDuration({
  startYmd,
  endYmd,
  dayPortion = 'FULL_DAY',
  holidayHalfMap = new Map(),
  weeklyOffSet = DEFAULT_WEEKLY_OFF_SET,
}) {
  const sMs = parseIsoDateOnly(startYmd)?.utcDate.getTime();
  const eMs = parseIsoDateOnly(endYmd)?.utcDate.getTime();
  if (sMs === undefined || eMs === undefined || sMs > eMs) {
    return { totalDays: 0, calendarDays: 0, excludedSundays: 0, excludedWeeklyOffs: 0, excludedHolidayUnits: 0, holidayNames: [] };
  }

  const portion = normalizeDayPortion(dayPortion) || 'FULL_DAY';
  let totalDays = 0;
  let calendarDays = 0;
  let excludedWeeklyOffs = 0;
  let excludedHolidayUnits = 0;
  const holidayNamesSet = new Set();

  for (let cur = sMs; cur <= eMs; cur += ONE_DAY_MS) {
    calendarDays += 1;
    if (weeklyOffSet.has(new Date(cur).getUTCDay())) {
      excludedWeeklyOffs += 1;
      continue;
    }
    const ymd = utcMsToYmd(cur);
    const hol = holidayHalfMap.get(ymd);
    if (hol) {
      for (const n of hol.holidayNames) holidayNamesSet.add(n);
    }

    if (portion === 'FIRST_HALF') {
      if (hol?.firstHalf) excludedHolidayUnits += 0.5;
      else totalDays += 0.5;
    } else if (portion === 'SECOND_HALF') {
      if (hol?.secondHalf) excludedHolidayUnits += 0.5;
      else totalDays += 0.5;
    } else {
      const holUnits = (hol?.firstHalf ? 0.5 : 0) + (hol?.secondHalf ? 0.5 : 0);
      excludedHolidayUnits += holUnits;
      totalDays += Math.max(0, 1.0 - holUnits);
    }
  }

  return {
    totalDays: round2(totalDays),
    calendarDays,
    excludedSundays: excludedWeeklyOffs,
    excludedWeeklyOffs,
    excludedHolidayUnits: round2(excludedHolidayUnits),
    holidayNames: Array.from(holidayNamesSet),
  };
}

/**
 * Deduplicate Approved individual LeaveRequest rows across [boundStartYmd, boundEndYmd]
 * at half-day grain (firstHalf / secondHalf), excluding configured weekly offs and Published Studio Holidays.
 * Shared by Leave Dashboard and Resource Reports!
 */
function computeDeduplicatedApprovedLeaveDays(
  leaveRows,
  holidayHalfMap,
  boundStartYmd,
  boundEndYmd,
  weeklyOffSet = DEFAULT_WEEKLY_OFF_SET
) {
  const bStartMs = parseIsoDateOnly(boundStartYmd)?.utcDate.getTime();
  const bEndMs = parseIsoDateOnly(boundEndYmd)?.utcDate.getTime();
  if (bStartMs === undefined || bEndMs === undefined || bStartMs > bEndMs) {
    return { leaveDays: 0, dayMap: new Map() };
  }

  const dayMap = new Map(); // Map<ymd, { firstHalf: boolean, secondHalf: boolean }>

  for (const lv of leaveRows || []) {
    const lStart = parseIsoDateOnly(lv.fromDate || lv.StartDateIso || lv.FromDate)?.utcDate.getTime();
    const lEnd = parseIsoDateOnly(lv.toDate || lv.EndDateIso || lv.ToDate)?.utcDate.getTime();
    if (lStart === undefined || lEnd === undefined) continue;

    const sMs = Math.max(lStart, bStartMs);
    const eMs = Math.min(lEnd, bEndMs);
    if (sMs > eMs) continue;

    const portion = normalizeDayPortion(lv.dayPortion || lv.DayPortion) || 'FULL_DAY';

    for (let cur = sMs; cur <= eMs; cur += ONE_DAY_MS) {
      if (weeklyOffSet.has(new Date(cur).getUTCDay())) continue;
      const ymd = utcMsToYmd(cur);
      const hol = holidayHalfMap.get(ymd);
      if (!dayMap.has(ymd)) {
        dayMap.set(ymd, { firstHalf: false, secondHalf: false });
      }
      const slot = dayMap.get(ymd);
      if ((portion === 'FULL_DAY' || portion === 'FIRST_HALF') && !hol?.firstHalf) {
        slot.firstHalf = true;
      }
      if ((portion === 'FULL_DAY' || portion === 'SECOND_HALF') && !hol?.secondHalf) {
        slot.secondHalf = true;
      }
    }
  }

  let leaveDays = 0;
  for (const slot of dayMap.values()) {
    if (slot.firstHalf) leaveDays += 0.5;
    if (slot.secondHalf) leaveDays += 0.5;
  }

  return { leaveDays: round2(leaveDays), dayMap };
}

/**
 * Resolve HR Holiday & Conflict authorization from SQL RolePermission + UserPermission.
 * Never assumes Admin role has HR privileges without verifying DB RBAC (Super Admin retains system root).
 */
async function resolveHrLeaveAuthorization(executor, userId, roleName) {
  const cleanRole = String(roleName || '').trim();
  const req = newExecutorRequest(executor);
  req.input('UserId', sql.BigInt, userId);

  const permRes = await req.query(`
    SELECT pm.PermissionName
    FROM RolePermission rp
    JOIN PermissionMaster pm ON rp.PermissionId = pm.PermissionId
    JOIN UserMaster u ON u.RoleId = rp.RoleId
    WHERE u.UserId = @UserId AND rp.IsActive = 1 AND pm.IsActive = 1
      AND pm.PermissionName IN ('hr.holidays', 'leave.approve', 'settings.edit', 'admin.view')
    UNION
    SELECT pm.PermissionName
    FROM UserPermission up
    JOIN PermissionMaster pm ON up.PermissionId = pm.PermissionId
    WHERE up.UserId = @UserId AND up.IsGrant = 1 AND up.IsActive = 1 AND pm.IsActive = 1
      AND pm.PermissionName IN ('hr.holidays', 'leave.approve', 'settings.edit', 'admin.view')
    EXCEPT
    SELECT pm.PermissionName
    FROM UserPermission up
    JOIN PermissionMaster pm ON up.PermissionId = pm.PermissionId
    WHERE up.UserId = @UserId AND up.IsGrant = 0 AND up.IsActive = 1 AND pm.IsActive = 1
      AND pm.PermissionName IN ('hr.holidays', 'leave.approve', 'settings.edit', 'admin.view')
  `);

  const perms = new Set((permRes.recordset || []).map((r) => r.PermissionName));

  // Explicit check if user was specifically denied hr.holidays
  const denyRes = await newExecutorRequest(executor)
    .input('UserId', sql.BigInt, userId)
    .query(`
      SELECT 1 AS denied
      FROM UserPermission up
      JOIN PermissionMaster pm ON up.PermissionId = pm.PermissionId
      WHERE up.UserId = @UserId AND up.IsActive = 1 AND up.IsGrant = 0 AND pm.PermissionName = 'hr.holidays'
    `);
  const explicitlyDeniedHr = (denyRes.recordset || []).length > 0;

  const isStudioExecRole = cleanRole === 'Super Admin' || cleanRole === 'Admin' || cleanRole === 'Production Head';
  const canManageHolidays =
    cleanRole === 'Super Admin' ||
    perms.has('hr.holidays') ||
    (!explicitlyDeniedHr && isStudioExecRole && perms.has('leave.approve') && (perms.has('settings.edit') || perms.has('admin.view')));

  const canResolveConflicts = canManageHolidays;
  return {
    canManageHolidays,
    canResolveConflicts,
    hasHrPermission: perms.has('hr.holidays'),
    effectiveLeavePermissions: Array.from(perms),
  };
}

/**
 * Fetch active Approved leaves + Published Studio Holiday coverage for one or more users on targetYmd.
 */
async function getUsersLeaveCoverageForDate(executor, userIds, targetYmd = getTodayYmdIst()) {
  const cleanIds = Array.from(new Set((userIds || []).map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)));
  const schema = await hasLeaveFeatureSchema(executor);
  const weeklyOff = await getWeeklyOffConfig(executor);
  const holidays = await getPublishedHolidaysInRange(executor, targetYmd, targetYmd);
  const holidayHalfMap = buildHolidayHalfMap(holidays, targetYmd, targetYmd, weeklyOff.weeklyOffSet);
  const holidayInfo = holidayHalfMap.get(targetYmd) || null;

  const coverageMap = new Map();
  for (const uid of cleanIds) {
    coverageMap.set(uid, {
      userId: uid,
      date: targetYmd,
      onLeave: false,
      dayPortion: null,
      dayPortionLabel: null,
      leaves: [],
      holiday: holidayInfo
        ? {
            firstHalf: holidayInfo.firstHalf,
            secondHalf: holidayInfo.secondHalf,
            dayPortion: holidayInfo.firstHalf && holidayInfo.secondHalf ? 'FULL_DAY' : (holidayInfo.firstHalf ? 'FIRST_HALF' : 'SECOND_HALF'),
            holidayNames: holidayInfo.holidayNames,
          }
        : null,
    });
  }

  if (cleanIds.length === 0) {
    return { coverageMap, holidayInfo };
  }

  const req = newExecutorRequest(executor);
  req.input('TargetDate', sql.Date, targetYmd);
  const portionColSql = schema.hasDayPortion ? 'l.DayPortion' : "'FULL_DAY' AS DayPortion";
  const lvRes = await req.query(`
    SELECT
      l.LeaveId,
      l.UserId,
      l.LeaveType,
      CONVERT(varchar(10), l.FromDate, 23) AS StartDateIso,
      CONVERT(varchar(10), l.ToDate, 23) AS EndDateIso,
      l.TotalDays,
      ${portionColSql}
    FROM LeaveRequest l
    WHERE l.IsDeleted = 0
      AND l.Status = 'Approved'
      AND l.UserId IN (${cleanIds.join(',')})
      AND l.FromDate <= @TargetDate
      AND l.ToDate >= @TargetDate
  `);

  for (const r of lvRes.recordset || []) {
    const uid = Number(r.UserId);
    const entry = coverageMap.get(uid);
    if (!entry) continue;
    const portion = normalizeDayPortion(r.DayPortion) || 'FULL_DAY';
    entry.leaves.push({
      leaveId: String(r.LeaveId),
      leaveType: r.LeaveType,
      dayPortion: portion,
      dayPortionLabel: formatDayPortionLabel(portion),
      startDate: r.StartDateIso,
      endDate: r.EndDateIso,
      totalDays: Number(r.TotalDays),
    });
  }

  for (const entry of coverageMap.values()) {
    if (entry.leaves.length > 0) {
      let hasFirst = false;
      let hasSecond = false;
      for (const lv of entry.leaves) {
        if (lv.dayPortion === 'FULL_DAY') { hasFirst = true; hasSecond = true; }
        if (lv.dayPortion === 'FIRST_HALF') hasFirst = true;
        if (lv.dayPortion === 'SECOND_HALF') hasSecond = true;
      }
      entry.onLeave = true;
      entry.dayPortion = hasFirst && hasSecond ? 'FULL_DAY' : (hasFirst ? 'FIRST_HALF' : 'SECOND_HALF');
      entry.dayPortionLabel = formatDayPortionLabel(entry.dayPortion);
    }
  }

  return { coverageMap, holidayInfo };
}

/**
 * Non-destructively flag when an employee has work activity (TimeLog or WorkStatus) on an Approved Leave date.
 * Preserves all TimeLog / ArtistWorkStatusLog records cleanly.
 */
async function checkAndFlagAttendanceConflictInTx(executor, { userId, workDateYmd, activitySource = 'TIMELOG', activityReferenceId = null, hoursWorked = 0 }) {
  const schema = await hasLeaveFeatureSchema(executor);
  if (!schema.hasConflictTable) return [];

  const target = parseIsoDateOnly(workDateYmd);
  if (!target) return [];

  const portionSql = schema.hasDayPortion ? 'l.DayPortion' : "'FULL_DAY' AS DayPortion";
  const lvRes = await newExecutorRequest(executor)
    .input('UserId', sql.BigInt, userId)
    .input('WorkDate', sql.Date, target.iso)
    .query(`
      SELECT l.LeaveId, ${portionSql}
      FROM LeaveRequest l
      WHERE l.UserId = @UserId
        AND l.IsDeleted = 0
        AND l.Status = 'Approved'
        AND l.FromDate <= @WorkDate
        AND l.ToDate >= @WorkDate
    `);

  const flagged = [];
  for (const lv of lvRes.recordset || []) {
    const leavePortion = normalizeDayPortion(lv.DayPortion) || 'FULL_DAY';
    const mergeReq = newExecutorRequest(executor)
      .input('UserId', sql.BigInt, userId)
      .input('LeaveId', sql.BigInt, lv.LeaveId)
      .input('ConflictDate', sql.Date, target.iso)
      .input('LeavePortion', sql.VarChar(20), leavePortion)
      .input('ActivitySource', sql.VarChar(30), activitySource)
      .input('ActivityRefId', sql.BigInt, activityReferenceId || null)
      .input('LoggedHours', sql.Decimal(8, 2), round2(hoursWorked || 0));

    await mergeReq.query(`
      IF NOT EXISTS (
        SELECT 1 FROM AttendanceLeaveConflict
        WHERE LeaveId = @LeaveId AND ConflictDate = @ConflictDate AND ActivitySource = @ActivitySource
      )
      BEGIN
        INSERT INTO AttendanceLeaveConflict (
          UserId, LeaveId, ConflictDate, LeavePortion, ActivitySource, ActivityReferenceId, LoggedHours, ConflictStatus, DetectedDate
        )
        VALUES (
          @UserId, @LeaveId, @ConflictDate, @LeavePortion, @ActivitySource, @ActivityRefId, @LoggedHours, 'OPEN', GETDATE()
        );
      END
      ELSE
      BEGIN
        UPDATE AttendanceLeaveConflict
        SET LoggedHours = CASE WHEN @LoggedHours > LoggedHours THEN @LoggedHours ELSE LoggedHours END
        WHERE LeaveId = @LeaveId AND ConflictDate = @ConflictDate AND ActivitySource = @ActivitySource AND ConflictStatus = 'OPEN';
      END
    `);
    flagged.push({ leaveId: String(lv.LeaveId), conflictDate: target.iso, leavePortion, activitySource });
  }
  return flagged;
}

/**
 * Scan TimeLog records against Approved LeaveRequest dates idempotently without modifying TimeLog rows.
 */
async function scanAttendanceLeaveConflicts(executor, { userId = null, leaveId = null, departmentId = null } = {}) {
  const schema = await hasLeaveFeatureSchema(executor);
  if (!schema.hasConflictTable) return 0;

  const weeklyOff = await getWeeklyOffConfig(executor);
  const offDaysList = weeklyOff.weeklyOffDays.length > 0 ? weeklyOff.weeklyOffDays : [];
  const offSkipSql = offDaysList.length > 0
    ? `AND (((DATEDIFF(DAY, '1900-01-07', tl.WorkDate) % 7) + 7) % 7) NOT IN (${offDaysList.join(',')})`
    : '';

  const portionSql = schema.hasDayPortion ? 'l.DayPortion' : "'FULL_DAY'";
  const req = newExecutorRequest(executor);
  const where = [
    'l.IsDeleted = 0',
    "l.Status = 'Approved'",
    'tl.WorkDate BETWEEN l.FromDate AND l.ToDate',
  ];

  if (userId) {
    req.input('UserId', sql.BigInt, userId);
    where.push('l.UserId = @UserId');
  }
  if (leaveId) {
    req.input('LeaveId', sql.BigInt, leaveId);
    where.push('l.LeaveId = @LeaveId');
  }
  if (departmentId) {
    req.input('DepartmentId', sql.BigInt, departmentId);
    where.push('u.HomeDepartmentId = @DepartmentId');
  }

  const holidaySkipSql = schema.hasHolidayTable
    ? `AND NOT EXISTS (
         SELECT 1 FROM StudioHoliday h
         WHERE h.IsDeleted = 0 AND h.Status = 'Published' AND h.DayPortion = 'FULL_DAY'
           AND tl.WorkDate BETWEEN h.StartDate AND h.EndDate
       )`
    : '';

  const res = await req.query(`
    INSERT INTO AttendanceLeaveConflict (
      UserId, LeaveId, ConflictDate, LeavePortion, ActivitySource, ActivityReferenceId, LoggedHours, ConflictStatus, DetectedDate
    )
    SELECT
      l.UserId,
      l.LeaveId,
      tl.WorkDate AS ConflictDate,
      ${portionSql} AS LeavePortion,
      'TIMELOG' AS ActivitySource,
      MAX(tl.TimeLogID) AS ActivityReferenceId,
      ROUND(SUM(
        CASE
          WHEN tl.HoursWorked IS NOT NULL AND tl.HoursWorked > 0 THEN CAST(tl.HoursWorked AS FLOAT)
          WHEN tl.StartTime IS NOT NULL AND tl.EndTime IS NOT NULL AND tl.EndTime > tl.StartTime
            THEN DATEDIFF(SECOND, tl.StartTime, tl.EndTime) / 3600.0
          ELSE 0
        END
      ), 2) AS LoggedHours,
      'OPEN' AS ConflictStatus,
      GETDATE() AS DetectedDate
    FROM LeaveRequest l
    JOIN UserMaster u ON l.UserId = u.UserId
    JOIN TimeLog tl ON tl.UserID = l.UserId
    JOIN TaskMaster tm ON tl.TaskID = tm.TaskID AND (tm.IsActive = 1 OR tm.IsActive IS NULL) AND (tm.IsDeleted = 0 OR tm.IsDeleted IS NULL)
    WHERE ${where.join(' AND ')}
      ${offSkipSql}
      ${holidaySkipSql}
      AND NOT EXISTS (
        SELECT 1 FROM AttendanceLeaveConflict alc
        WHERE alc.LeaveId = l.LeaveId AND alc.ConflictDate = tl.WorkDate AND alc.ActivitySource = 'TIMELOG'
      )
    GROUP BY l.UserId, l.LeaveId, tl.WorkDate, ${portionSql};

    SELECT @@ROWCOUNT AS insertedCount;
  `);
  return Number(res.recordset?.[0]?.insertedCount || 0);
}

module.exports = {
  VALID_DAY_PORTIONS,
  VALID_HOLIDAY_TYPES,
  DEFAULT_WEEKLY_OFF_SET,
  DAY_NAMES,
  getTodayYmdIst,
  parseIsoDateOnly,
  utcMsToYmd,
  round2,
  normalizeDayPortion,
  formatDayPortionLabel,
  portionsOverlap,
  hasLeaveFeatureSchema,
  getWeeklyOffConfig,
  findNextWeeklyOffOccurrence,
  getPublishedHolidaysInRange,
  buildHolidayHalfMap,
  calculateEffectiveWorkingDays,
  calculateHolidayDuration,
  calculateEffectiveLeaveDuration,
  computeDeduplicatedApprovedLeaveDays,
  resolveHrLeaveAuthorization,
  getUsersLeaveCoverageForDate,
  checkAndFlagAttendanceConflictInTx,
  scanAttendanceLeaveConflicts,
};
