const { getResourceUtilizationReport } = require('./resourceReportService');
const { getArtistEfficiencyReport } = require('./artistEfficiencyService');
const { getShotUtilizationReport } = require('./shotUtilizationService');
const { getDateWiseUtilizationReport } = require('./dateWiseReportService');
const { getShowUtilizationReport } = require('./showUtilizationService');
const { getBatchUtilizationReport } = require('./batchUtilizationService');
const { round2, ReportHttpError } = require('../utils/resourceReportHelper');
const {
  buildSafeFilename,
  writeCsvToStream,
  writeExcelToStream,
  writePdfToStream
} = require('../utils/exportRenderers');

const VALID_REPORT_TYPES = [
  'resource-utilization',
  'artist-efficiency',
  'shot-utilization',
  'date-utilization',
  'show-utilization',
  'batch-utilization'
];

const VALID_FORMATS = ['xlsx', 'csv', 'pdf'];

const ALL_RECORDS_PAGINATION = {
  page: 1,
  pageSize: Number.MAX_SAFE_INTEGER,
  offset: 0
};

function normalizeExportParams(reportType, format) {
  const cleanType = String(reportType || '').trim().toLowerCase();
  const cleanFormat = String(format || '').trim().toLowerCase();

  if (!VALID_REPORT_TYPES.includes(cleanType)) {
    throw new ReportHttpError(
      400,
      'INVALID_EXPORT_REPORT',
      `Invalid reportType "${cleanType}". Expected one of: ${VALID_REPORT_TYPES.join(', ')}.`
    );
  }
  if (!VALID_FORMATS.includes(cleanFormat)) {
    throw new ReportHttpError(
      400,
      'INVALID_EXPORT_FORMAT',
      `Invalid format "${cleanFormat}". Expected one of: ${VALID_FORMATS.join(', ')}.`
    );
  }

  return { reportType: cleanType, format: cleanFormat };
}

/**
 * Fetch complete unpaginated dataset from the exact Phase 2 reporting services
 * so exported totals and line items always match UI/API calculations 1:1.
 */
async function fetchFullReportDataset(reportType, filters, scope, { pool = null } = {}) {
  switch (reportType) {
    case 'resource-utilization':
      return getResourceUtilizationReport({ filters, scope, pagination: ALL_RECORDS_PAGINATION, pool });
    case 'artist-efficiency':
      return getArtistEfficiencyReport({ filters, scope, pagination: ALL_RECORDS_PAGINATION, includeMonthlyComparison: true });
    case 'shot-utilization':
      return getShotUtilizationReport({ filters, scope, pagination: ALL_RECORDS_PAGINATION });
    case 'date-utilization':
      return getDateWiseUtilizationReport({ filters, scope, pagination: ALL_RECORDS_PAGINATION });
    case 'show-utilization':
      return getShowUtilizationReport({ filters, scope, pagination: ALL_RECORDS_PAGINATION });
    case 'batch-utilization':
      return getBatchUtilizationReport({ filters, scope, pagination: ALL_RECORDS_PAGINATION });
    default:
      throw new ReportHttpError(400, 'INVALID_EXPORT_REPORT', `Unsupported reportType: ${reportType}`);
  }
}

function buildExportDescriptor(reportType, data) {
  if (reportType === 'resource-utilization') {
    const templateCols = data.columns || [];
    const colSpecs = [
      { key: 'departmentName', header: 'Department', type: 'text', pdfWeight: 1.35, minWidth: 14 },
      ...templateCols.map((c) => ({
        key: c.key,
        header: c.label,
        type: 'daily',
        pdfWeight: 1.0,
        minWidth: Math.max(9, String(c.label || '').length + 2)
      })),
      { key: 'grandTotal', header: 'Grand Total', type: 'daily', pdfWeight: 1.15, minWidth: 13 }
    ];

    const pivotRows = (data.rows || []).map((r) => {
      const flat = {
        departmentName: r.departmentName,
        grandTotal: Number(r.grandTotal || 0),
        _rowKind: 'normal'
      };
      for (const col of templateCols) {
        flat[col.key] = Number(r.values?.[col.key] || 0);
      }
      return flat;
    });

    const g = data.grandTotal || { values: {}, grandTotal: 0 };
    const totalRow = {
      departmentName: 'Grand Total',
      grandTotal: Number(g.grandTotal || 0)
    };
    for (const col of templateCols) {
      totalRow[col.key] = Number(g.values?.[col.key] || 0);
    }

    const unavailList = (data.unavailableCategories || []).map((u) => u.label).join(', ');
    const unmappedList = (data.unmappedProjects || [])
      .map((u) => `${u.projectCode}: ${u.dailySum}`)
      .join(', ');

    const notes = [
      'Sum of Daily: Project columns = Eligible Artist TimeLog Hours / 8.0; LEAD = Verified Team Lead TimeLog Hours / 8.0; LEAVE = Approved LeaveRequest Mon-Sat days.',
      unavailList
        ? `Categories without database source (shown as 0, never fabricated): ${unavailList}.`
        : 'All columns backed by verified database sources.',
      ...(unmappedList
        ? [`Other DB projects outside the 12-column template: ${unmappedList}.`]
        : [])
    ];

    return {
      title: 'Overall Resource Utilization — Sum of Daily Pivot',
      csv: { columns: colSpecs, rows: pivotRows, totalRow },
      pdf: { columns: colSpecs, rows: pivotRows, totalRow, notes },
      excelSheets: [
        { name: 'Sum of Daily', columns: colSpecs, rows: pivotRows, totalRow, notes }
      ]
    };
  }

  if (reportType === 'artist-efficiency') {
    const leaveColType = data.leaveTrackingAvailable === false ? 'text' : 'int';
    const columns = [
      { key: 'artistName', header: 'Artist Name', type: 'text', pdfWeight: 1.8 },
      { key: 'sumOfDaily', header: 'Sum of Daily', type: 'daily', pdfWeight: 0.9 },
      { key: 'assignedBid', header: 'Sum of Assigned Bid', type: 'number', pdfWeight: 1.0 },
      { key: 'utilizedBid', header: 'Sum of Utilized Bid', type: 'number', pdfWeight: 1.0 },
      { key: 'remainingBid', header: 'Sum of Remain Bid', type: 'number', highlightNegative: true, pdfWeight: 1.0 },
      { key: 'leavesDisplay', header: 'Leaves', type: leaveColType, pdfWeight: 0.7 },
      { key: 'efficiencyPct', header: 'Efficiency', type: 'pct', pdfWeight: 0.9 }
    ];

    const exportRows = (data.items || []).map((r) => ({
      ...r,
      sumOfDaily: r.sumOfDaily ?? r.totalDailyAvailabilityBid ?? 0,
      leavesDisplay: r.approvedLeaveDays === null || r.approvedLeaveDays === undefined ? 'N/A' : Number(r.approvedLeaveDays)
    }));

    const g = data.grandTotal || {};
    const totalRow = {
      artistName: 'Grand Total',
      sumOfDaily: g.sumOfDaily ?? g.totalDailyAvailabilityBid ?? 0,
      assignedBid: g.assignedBid ?? 0,
      utilizedBid: g.utilizedBid ?? 0,
      remainingBid: g.remainingBid ?? 0,
      leavesDisplay: g.approvedLeaveDays === null || g.approvedLeaveDays === undefined ? 'N/A' : Number(g.approvedLeaveDays),
      efficiencyPct: g.efficiencyPct
    };

    const notes = [
      'Sum of Daily = Working Days (Mon-Sat, excl. Sunday) - Approved Leave Days (Mon-Sat) | Sum of Remain Bid = Assigned Bid - Utilized Bid | Efficiency = (Utilized Bid / Assigned Bid) x 100 | Leaves: Approved Mon-Sat days only.'
    ];

    return {
      title: 'Artist Efficiency Report',
      csv: { columns, rows: exportRows, totalRow },
      pdf: { columns, rows: exportRows, totalRow, notes },
      excelSheets: [
        { name: 'Artist Efficiency', columns, rows: exportRows, totalRow, notes }
      ]
    };
  }

  if (reportType === 'shot-utilization') {
    const columns = [
      { key: 'projectCode', header: 'Show', type: 'text', pdfWeight: 0.8 },
      { key: 'sequenceCode', header: 'Sequence', type: 'text', pdfWeight: 0.9 },
      { key: 'shotCode', header: 'Shot Name', type: 'text', pdfWeight: 1.7 },
      { key: 'department', header: 'Department', type: 'text', pdfWeight: 0.9 },
      { key: 'assignedArtist', header: 'Assigned Artist', type: 'text', pdfWeight: 1.6 },
      { key: 'showBids', header: 'Show Bids', type: 'number', pdfWeight: 0.8 },
      { key: 'assignedBid', header: 'Assigned Bid', type: 'number', pdfWeight: 0.8 },
      { key: 'utilizedBid', header: 'Utilized Bid', type: 'number', pdfWeight: 0.8 },
      { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true, pdfWeight: 0.8 },
      { key: 'utilizationPct', header: 'Util %', type: 'pct', pdfWeight: 0.7 },
      { key: 'taskStatus', header: 'Task Status', type: 'text', pdfWeight: 1.0 }
    ];

    const g = data.grandTotal || {};
    const totalRow = {
      projectCode: 'GRAND TOTAL',
      sequenceCode: '-',
      shotCode: `${g.totalShots ?? 0} Shots (${g.totalTasks ?? 0} Tasks)`,
      department: '-',
      assignedArtist: '-',
      showBids: g.showBids,
      assignedBid: g.assignedBid,
      utilizedBid: g.utilizedBid,
      remainingBid: g.remainingBid,
      utilizationPct: g.utilizationPct,
      taskStatus: `Over-Utilized: ${g.overUtilizedShotsCount ?? 0}`
    };

    const taskDetailRows = [];
    for (const s of data.items || []) {
      for (const t of s.tasks || []) {
        taskDetailRows.push({
          projectCode: s.projectCode,
          sequenceCode: s.sequenceCode,
          shotCode: s.shotCode,
          taskCode: t.taskCode,
          departmentName: t.departmentName,
          assignedArtist: t.assignedArtist,
          showBid: t.showBid,
          assignedBid: t.assignedBid,
          utilizedBid: t.utilizedBid,
          remainingBid: t.remainingBid,
          taskStatus: t.taskStatus
        });
      }
    }

    const taskCols = [
      { key: 'projectCode', header: 'Show', type: 'text' },
      { key: 'sequenceCode', header: 'Sequence', type: 'text' },
      { key: 'shotCode', header: 'Shot Name', type: 'text' },
      { key: 'taskCode', header: 'Task Code', type: 'text' },
      { key: 'departmentName', header: 'Department', type: 'text' },
      { key: 'assignedArtist', header: 'Assigned Artist', type: 'text' },
      { key: 'showBid', header: 'Show Bid', type: 'number' },
      { key: 'assignedBid', header: 'Assigned Bid', type: 'number' },
      { key: 'utilizedBid', header: 'Utilized Bid', type: 'number' },
      { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true },
      { key: 'taskStatus', header: 'Status', type: 'text' }
    ];

    return {
      title: 'Shot-wise Bid & Utilization Report',
      csv: { columns, rows: data.items || [], totalRow },
      pdf: { columns, rows: data.items || [], totalRow, notes: [] },
      excelSheets: [
        { name: 'Shot Utilization', columns, rows: data.items || [], totalRow },
        { name: 'Task Breakdown', columns: taskCols, rows: taskDetailRows, totalRow: null }
      ]
    };
  }

  if (reportType === 'date-utilization') {
    const projectCols = data.projectColumns || [];
    const columns = [
      { key: 'departmentName', header: 'Department', type: 'text', pdfWeight: 1.2 },
      { key: 'dailyAvailabilityBid', header: 'Daily Avail', type: 'number', pdfWeight: 0.9 },
      ...projectCols.map((p) => ({
        key: `proj_${p.projectCode}`,
        header: `${p.projectCode} (Util)`,
        type: 'number',
        pdfWeight: 0.85
      })),
      { key: 'approvedLeaveBid', header: 'Leave (Non-Prod)', type: 'number', pdfWeight: 0.9 },
      { key: 'breakBid', header: 'Break (Non-Prod)', type: 'number', pdfWeight: 0.9 },
      { key: 'idleBid', header: 'Idle (Non-Prod)', type: 'number', pdfWeight: 0.9 },
      { key: 'assignedBid', header: 'Total Assigned', type: 'number', pdfWeight: 0.95 },
      { key: 'utilizedBid', header: 'Total Utilized', type: 'number', pdfWeight: 0.95 },
      { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true, pdfWeight: 0.95 }
    ];

    const pivotRows = (data.departmentPivot || []).map((row) => {
      const flat = {
        departmentName: row.departmentName,
        dailyAvailabilityBid: row.dailyAvailabilityBid,
        approvedLeaveBid: row.approvedLeaveBid,
        breakBid: row.breakBid,
        idleBid: row.idleBid,
        assignedBid: row.assignedBid,
        utilizedBid: row.utilizedBid,
        remainingBid: row.remainingBid
      };
      for (const p of projectCols) {
        flat[`proj_${p.projectCode}`] = round2(row.projectCells?.[p.projectCode]?.utilizedBid || 0);
      }
      return flat;
    });

    const g = data.grandTotal || {};
    const totalRow = {
      departmentName: 'GRAND TOTAL',
      dailyAvailabilityBid: g.dailyAvailabilityBid,
      approvedLeaveBid: g.approvedLeaveBid,
      breakBid: round2((g.breakHours || 0) / 8.0),
      idleBid: round2((g.idleHours || 0) / 8.0),
      assignedBid: g.assignedBid,
      utilizedBid: g.utilizedBid,
      remainingBid: g.remainingBid
    };
    for (const p of projectCols) {
      totalRow[`proj_${p.projectCode}`] = round2(p.utilizedBid || 0);
    }

    const periodFlatRows = [];
    for (const per of data.items || []) {
      for (const d of per.departments || []) {
        periodFlatRows.push({
          periodKey: per.periodKey,
          periodType: per.periodType,
          departmentName: d.departmentName,
          assignedBid: d.assignedBid,
          utilizedBid: d.utilizedBid,
          remainingBid: d.remainingBid
        });
      }
    }
    const periodCols = [
      { key: 'periodKey', header: 'Period', type: 'text' },
      { key: 'periodType', header: 'Granularity', type: 'text' },
      { key: 'departmentName', header: 'Department', type: 'text' },
      { key: 'assignedBid', header: 'Assigned Bid', type: 'number' },
      { key: 'utilizedBid', header: 'Utilized Bid', type: 'number' },
      { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true }
    ];

    const notes = [
      'Leave, Break, and Idle columns represent non-productive time strictly excluded from Utilized Bid. Training: NOT_TRACKED.'
    ];

    return {
      title: `Date-wise Department & Project Utilization (${String(data.periodType || 'daily').toUpperCase()})`,
      csv: { columns, rows: pivotRows, totalRow },
      pdf: { columns, rows: pivotRows, totalRow, notes },
      excelSheets: [
        { name: 'Dept x Project Pivot', columns, rows: pivotRows, totalRow, notes },
        { name: 'Period Timeline', columns: periodCols, rows: periodFlatRows, totalRow: null }
      ]
    };
  }

  if (reportType === 'show-utilization') {
    const columns = [
      { key: 'projectCode', header: 'Show Code', type: 'text', pdfWeight: 0.9 },
      { key: 'projectName', header: 'Project / Show', type: 'text', pdfWeight: 1.4 },
      { key: 'projectStatus', header: 'Status', type: 'text', pdfWeight: 0.9 },
      { key: 'totalArtistsAssigned', header: 'Artists', type: 'int', pdfWeight: 0.65 },
      { key: 'totalDailyAvailabilityBid', header: 'Availability', type: 'number', pdfWeight: 0.85 },
      { key: 'totalShowBids', header: 'Show Bids', type: 'number', pdfWeight: 0.85 },
      { key: 'totalAssignedBid', header: 'Assigned Bid', type: 'number', pdfWeight: 0.85 },
      { key: 'totalUtilizedBid', header: 'Utilized Bid', type: 'number', pdfWeight: 0.85 },
      { key: 'totalRemainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true, pdfWeight: 0.9 },
      { key: 'bidUtilizationPct', header: 'Util %', type: 'pct', pdfWeight: 0.75 },
      { key: 'completedTasksCount', header: 'Completed Tasks', type: 'int', pdfWeight: 0.8 },
      { key: 'wipTasksCount', header: 'WIP Tasks', type: 'int', pdfWeight: 0.7 },
      { key: 'overUtilizedShotsCount', header: 'Over-Util Shots', type: 'int', pdfWeight: 0.8 }
    ];

    const g = data.grandTotal || {};
    const totalRow = {
      projectCode: 'GRAND TOTAL',
      projectName: `${g.totalShows ?? 0} Shows`,
      projectStatus: '-',
      totalArtistsAssigned: null,
      totalDailyAvailabilityBid: null,
      totalShowBids: g.totalShowBids,
      totalAssignedBid: g.totalAssignedBid,
      totalUtilizedBid: g.totalUtilizedBid,
      totalRemainingBid: g.totalRemainingBid,
      bidUtilizationPct: g.bidUtilizationPct,
      completedTasksCount: g.completedTasksCount,
      wipTasksCount: g.wipTasksCount,
      overUtilizedShotsCount: g.overUtilizedShotsCount
    };

    const deptArtistRows = [];
    const shotRows = [];
    for (const sh of data.items || []) {
      for (const a of sh.artistUtilization || []) {
        deptArtistRows.push({
          projectCode: sh.projectCode,
          departmentName: a.departmentName,
          artistName: a.artistName,
          employeeCode: a.employeeCode,
          assignedBid: a.assignedBid,
          utilizedBid: a.utilizedBid,
          remainingBid: a.remainingBid
        });
      }
      for (const shot of sh.shotUtilization || []) {
        shotRows.push({
          projectCode: sh.projectCode,
          sequenceCode: shot.sequenceCode,
          shotCode: shot.shotCode,
          showBids: shot.showBids,
          assignedBid: shot.assignedBid,
          utilizedBid: shot.utilizedBid,
          remainingBid: shot.remainingBid
        });
      }
    }

    const daCols = [
      { key: 'projectCode', header: 'Show', type: 'text' },
      { key: 'departmentName', header: 'Department', type: 'text' },
      { key: 'artistName', header: 'Artist Name', type: 'text' },
      { key: 'employeeCode', header: 'Emp Code', type: 'text' },
      { key: 'assignedBid', header: 'Assigned Bid', type: 'number' },
      { key: 'utilizedBid', header: 'Utilized Bid', type: 'number' },
      { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true }
    ];
    const shotCols = [
      { key: 'projectCode', header: 'Show', type: 'text' },
      { key: 'sequenceCode', header: 'Sequence', type: 'text' },
      { key: 'shotCode', header: 'Shot Name', type: 'text' },
      { key: 'showBids', header: 'Show Bids', type: 'number' },
      { key: 'assignedBid', header: 'Assigned Bid', type: 'number' },
      { key: 'utilizedBid', header: 'Utilized Bid', type: 'number' },
      { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true }
    ];

    return {
      title: 'Show-wise Resource Utilization Report',
      csv: { columns, rows: data.items || [], totalRow },
      pdf: { columns, rows: data.items || [], totalRow, notes: [] },
      excelSheets: [
        { name: 'Show Summary', columns, rows: data.items || [], totalRow },
        { name: 'Show Artist Breakdown', columns: daCols, rows: deptArtistRows, totalRow: null },
        { name: 'Show Shot Breakdown', columns: shotCols, rows: shotRows, totalRow: null }
      ]
    };
  }

  // Report 6: batch-utilization
  const columns = [
    { key: 'batchNo', header: 'Batch ID / No', type: 'text', pdfWeight: 1.0 },
    { key: 'batchName', header: 'Batch Name', type: 'text', pdfWeight: 1.5 },
    { key: 'batchCode', header: 'Package / Batch', type: 'text', pdfWeight: 0.7 },
    { key: 'projectCode', header: 'Show', type: 'text', pdfWeight: 0.7 },
    { key: 'department', header: 'Department', type: 'text', pdfWeight: 0.8 },
    { key: 'totalShots', header: 'Shots', type: 'int', pdfWeight: 0.55 },
    { key: 'totalTasks', header: 'Tasks', type: 'int', pdfWeight: 0.55 },
    { key: 'completedTasks', header: 'Done', type: 'int', pdfWeight: 0.55 },
    { key: 'estimatedBid', header: 'Show Bid', type: 'number', pdfWeight: 0.75 },
    { key: 'assignedBid', header: 'Assigned Bid', type: 'number', pdfWeight: 0.8 },
    { key: 'utilizedBid', header: 'Utilized Bid', type: 'number', pdfWeight: 0.8 },
    { key: 'remainingBid', header: 'Remaining Bid', type: 'number', highlightNegative: true, pdfWeight: 0.8 },
    { key: 'utilizationPct', header: 'Util %', type: 'pct', pdfWeight: 0.7 },
    { key: 'completionStatus', header: 'Status', type: 'text', pdfWeight: 0.85 }
  ];

  const g = data.grandTotal || {};
  const totalRow = {
    batchNo: 'GRAND TOTAL',
    batchName: `${g.totalBatches ?? 0} Batches`,
    batchCode: '-',
    projectCode: '-',
    department: '-',
    totalShots: g.totalShots,
    totalTasks: g.totalTasks,
    completedTasks: g.completedTasks,
    estimatedBid: g.estimatedBid,
    assignedBid: g.assignedBid,
    utilizedBid: g.utilizedBid,
    remainingBid: g.remainingBid,
    utilizationPct: g.utilizationPct,
    completionStatus: '-'
  };

  return {
    title: 'Batch-wise Utilization Report',
    csv: { columns, rows: data.items || [], totalRow },
    pdf: { columns, rows: data.items || [], totalRow, notes: [data.batchSourceNote] },
    excelSheets: [
      { name: 'Batch Utilization', columns, rows: data.items || [], totalRow, notes: [data.batchSourceNote] }
    ]
  };
}

/**
 * Stream exported report (xlsx, csv, pdf) to an Express HTTP response or file Writable stream.
 */
async function exportResourceReportToStream({ reportType, format, filters, scope, outputStream, expressRes = null, inlineDisposition = false, pool = null }) {
  const { reportType: cleanType, format: cleanFormat } = normalizeExportParams(reportType, format);
  const data = await fetchFullReportDataset(cleanType, filters, scope, { pool });
  const descriptor = buildExportDescriptor(cleanType, data);
  const filename = buildSafeFilename(cleanType, cleanFormat);

  const meta = {
    filters,
    window: data.window,
    scope: data.scope,
    rolePopulation: data.rolePopulation
  };

  if (expressRes) {
    const contentType =
      cleanFormat === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : cleanFormat === 'csv'
        ? 'text/csv; charset=utf-8'
        : 'application/pdf';
    const dispType = inlineDisposition && cleanFormat === 'pdf' ? 'inline' : 'attachment';
    expressRes.setHeader('Content-Type', contentType);
    expressRes.setHeader('Content-Disposition', `${dispType}; filename="${filename}"`);
    expressRes.setHeader('Cache-Control', 'no-store');
  }

  const targetStream = expressRes || outputStream;

  if (cleanFormat === 'csv') {
    writeCsvToStream(targetStream, descriptor.csv);
  } else if (cleanFormat === 'xlsx') {
    await writeExcelToStream(targetStream, {
      title: descriptor.title,
      meta,
      sheets: descriptor.excelSheets
    });
  } else if (cleanFormat === 'pdf') {
    await new Promise((resolve, reject) => {
      targetStream.once('finish', resolve);
      targetStream.once('error', reject);
      writePdfToStream(targetStream, {
        title: descriptor.title,
        meta,
        columns: descriptor.pdf.columns,
        rows: descriptor.pdf.rows,
        totalRow: descriptor.pdf.totalRow,
        notes: descriptor.pdf.notes
      });
    });
  }

  return {
    filename,
    reportType: cleanType,
    format: cleanFormat,
    grandTotal: data.grandTotal,
    totalRecords: data.pagination?.totalRecords ?? descriptor.csv.rows.length
  };
}

module.exports = {
  VALID_REPORT_TYPES,
  VALID_FORMATS,
  normalizeExportParams,
  fetchFullReportDataset,
  buildExportDescriptor,
  exportResourceReportToStream
};
