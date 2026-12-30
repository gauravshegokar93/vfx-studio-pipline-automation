const { sql, config } = require('../config/db');
const authMiddleware = require('../middleware/authMiddleware');
const {
  ReportHttpError,
  parseAndValidateFilters,
  normalizePagination,
  resolveResourceReportScope,
  getFilterOptions
} = require('../utils/resourceReportHelper');
const { getResourceUtilizationReport } = require('../services/resourceReportService');
const { getArtistEfficiencyReport } = require('../services/artistEfficiencyService');
const { getShotUtilizationReport } = require('../services/shotUtilizationService');
const { getDateWiseUtilizationReport } = require('../services/dateWiseReportService');
const { getShowUtilizationReport } = require('../services/showUtilizationService');
const { getBatchUtilizationReport } = require('../services/batchUtilizationService');
const {
  normalizeExportParams,
  exportResourceReportToStream
} = require('../services/resourceReportExportService');

// Enforce authenticated identity at route boundary; detailed studio/department/self RBAC is enforced inside resolveResourceReportScope via SQL UserMaster.
const securedResourceReport = (handler) =>
  authMiddleware(
    [
      'reports.view',
      'Super Admin',
      'Admin',
      'Production Head',
      'Project Manager',
      'Department Supervisor',
      'Team Lead',
      'Lead'
    ],
    handler
  );

const securedReportExport = (handler) => authMiddleware(['reports.export'], handler);
const securedReportPrint = (handler) => authMiddleware(['reports.print'], handler);

function handleReportError(res, tag, err) {
  if (err instanceof ReportHttpError || err?.name === 'ReportHttpError') {
    return res.status(err.statusCode || 400).json({
      success: false,
      error: err.code || 'BAD_REQUEST',
      message: err.message
    });
  }
  console.error(`[${tag}] Error:`, err);
  return res.status(500).json({
    success: false,
    error: 'SERVER_ERROR',
    message: `Failed to generate ${tag} report.`,
    details: err.message
  });
}

async function getResourceReportFilters(req, res) {
  try {
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, {});
    const options = await getFilterOptions(pool, scope);
    return res.status(200).json({
      success: true,
      scope: scope.scopeLevel,
      authorizedDepartmentId: scope.departmentId,
      authorizedStageId: scope.stageId,
      options
    });
  } catch (err) {
    return handleReportError(res, 'getResourceReportFilters', err);
  }
}

async function getResourceUtilization(req, res) {
  try {
    const filters = parseAndValidateFilters(req.query, { defaultDateRange: 'all' });
    const pagination = normalizePagination(req.query, 50, 200);
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, filters);
    const data = await getResourceUtilizationReport({ filters, scope, pagination });
    return res.status(200).json(data);
  } catch (err) {
    return handleReportError(res, 'getResourceUtilization', err);
  }
}

async function getArtistEfficiency(req, res) {
  try {
    const q = { ...(req.query || {}) };
    if (q.date && !q.startDate && !q.endDate) {
      q.startDate = q.date;
      q.endDate = q.date;
    }
    if ((q.date || (q.dateRange === 'custom' && q.startDate && q.endDate)) && !q.availabilityMode) {
      q.availabilityMode = 'full_month';
    }
    const filters = parseAndValidateFilters(q, { defaultDateRange: 'all' });
    const pagination = normalizePagination(req.query, 100, 500);
    const includeMonthlyComparison = String(req.query?.includeComparison || 'false').toLowerCase() === 'true';
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, filters);
    const data = await getArtistEfficiencyReport({ filters, scope, pagination, includeMonthlyComparison });
    return res.status(200).json(data);
  } catch (err) {
    return handleReportError(res, 'getArtistEfficiency', err);
  }
}

async function getShotUtilization(req, res) {
  try {
    const filters = parseAndValidateFilters(req.query, { defaultDateRange: 'all' });
    const pagination = normalizePagination(req.query, 50, 200);
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, filters);
    const data = await getShotUtilizationReport({ filters, scope, pagination });
    return res.status(200).json(data);
  } catch (err) {
    return handleReportError(res, 'getShotUtilization', err);
  }
}

async function getDateUtilization(req, res) {
  try {
    // Support single ?date=YYYY-MM-DD shorthand cleanly as well as startDate/endDate or dateRange
    const q = { ...(req.query || {}) };
    if (q.date && !q.startDate && !q.endDate) {
      q.startDate = q.date;
      q.endDate = q.date;
    }
    const filters = parseAndValidateFilters(q, { defaultDateRange: 'this_month', defaultPeriodType: 'daily' });
    const pagination = normalizePagination(req.query, 50, 200);
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, filters);
    const data = await getDateWiseUtilizationReport({ filters, scope, pagination });
    return res.status(200).json(data);
  } catch (err) {
    return handleReportError(res, 'getDateUtilization', err);
  }
}

async function getShowUtilization(req, res) {
  try {
    const filters = parseAndValidateFilters(req.query, { defaultDateRange: 'all' });
    const pagination = normalizePagination(req.query, 20, 100);
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, filters);
    const data = await getShowUtilizationReport({ filters, scope, pagination });
    return res.status(200).json(data);
  } catch (err) {
    return handleReportError(res, 'getShowUtilization', err);
  }
}

async function getBatchUtilization(req, res) {
  try {
    const filters = parseAndValidateFilters(req.query, { defaultDateRange: 'all' });
    const pagination = normalizePagination(req.query, 50, 200);
    const pool = await sql.connect(config);
    const scope = await resolveResourceReportScope(pool, req.user, filters);
    const data = await getBatchUtilizationReport({ filters, scope, pagination });
    return res.status(200).json(data);
  } catch (err) {
    return handleReportError(res, 'getBatchUtilization', err);
  }
}

function getExportFilterDefaults(reportType, query) {
  const q = { ...(query || {}) };
  if ((reportType === 'date-utilization' || reportType === 'artist-efficiency') && q.date && !q.startDate && !q.endDate) {
    q.startDate = q.date;
    q.endDate = q.date;
  }
  if (reportType === 'artist-efficiency') {
    if ((q.date || (q.dateRange === 'custom' && q.startDate && q.endDate)) && !q.availabilityMode) {
      q.availabilityMode = 'full_month';
    }
    return parseAndValidateFilters(q, { defaultDateRange: 'all' });
  }
  if (reportType === 'date-utilization') {
    return parseAndValidateFilters(q, { defaultDateRange: 'this_month', defaultPeriodType: 'daily' });
  }
  return parseAndValidateFilters(q, { defaultDateRange: 'all' });
}

async function handleExportExecution(req, res, { inlinePrint = false } = {}) {
  const reportType = req.params?.reportType || req.query?.reportType;
  const format = inlinePrint ? 'pdf' : (req.query?.format || '');

  const { reportType: cleanType, format: cleanFormat } = normalizeExportParams(reportType, format);

  // If caller uses /export?format=pdf&intent=print, require reports.print as well for non-admin roles
  const isSuperAdmin = req.user?.roleName === 'Super Admin' || req.user?.roleName === 'Admin';
  if (!inlinePrint && req.query?.intent === 'print' && !isSuperAdmin) {
    const perms = req.user?.permissions || [];
    if (!perms.includes('reports.print')) {
      return res.status(403).json({
        success: false,
        error: 'FORBIDDEN',
        message: 'Forbidden: reports.print permission required.'
      });
    }
  }

  const filters = getExportFilterDefaults(cleanType, req.query);
  const pool = await sql.connect(config);
  const scope = await resolveResourceReportScope(pool, req.user, filters);

  await exportResourceReportToStream({
    reportType: cleanType,
    format: cleanFormat,
    filters,
    scope,
    expressRes: res,
    inlineDisposition: inlinePrint || req.query?.intent === 'print'
  });
}

async function exportResourceReport(req, res) {
  try {
    await handleExportExecution(req, res, { inlinePrint: false });
  } catch (err) {
    if (res.headersSent) {
      console.error('[exportResourceReport] Stream error after headers sent:', err);
      if (!res.writableEnded) res.end();
      return;
    }
    return handleReportError(res, 'exportResourceReport', err);
  }
}

async function printResourceReport(req, res) {
  try {
    await handleExportExecution(req, res, { inlinePrint: true });
  } catch (err) {
    if (res.headersSent) {
      console.error('[printResourceReport] Stream error after headers sent:', err);
      if (!res.writableEnded) res.end();
      return;
    }
    return handleReportError(res, 'printResourceReport', err);
  }
}

module.exports = {
  getResourceReportFilters: securedResourceReport(getResourceReportFilters),
  getResourceUtilization: securedResourceReport(getResourceUtilization),
  getArtistEfficiency: securedResourceReport(getArtistEfficiency),
  getShotUtilization: securedResourceReport(getShotUtilization),
  getDateUtilization: securedResourceReport(getDateUtilization),
  getShowUtilization: securedResourceReport(getShowUtilization),
  getBatchUtilization: securedResourceReport(getBatchUtilization),
  exportResourceReport: securedReportExport(exportResourceReport),
  printResourceReport: securedReportPrint(printResourceReport)
};
