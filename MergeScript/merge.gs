/**
 * Weekly opportunity consolidation
 * --------------------------------
 * 1. Reads the "Latest" tab of every source spreadsheet listed in CONFIG.
 * 2. Keeps only the columns listed in CONFIG.COLUMNS, matched by header name
 *    (case-insensitive and trimmed, so the column order in each source sheet does not matter).
 * 3. Creates a tab named after today's date (yyyy-MM-dd) in the destination spreadsheet,
 *    as a copy of the template tab (if one is configured), and writes the merged result in it.
 *    The template's header row decides the column order:
 *      - a header found in COLUMNS (or the Source column) = data column, filled by the script
 *      - any other column = template column: its row 2 formula is copied down to every row
 *    If today's tab already exists, it is recreated.
 * 4. Emails a direct link to that tab, with a per-source summary (rows read, errors, missing columns).
 */

// ============================== CONFIG ==============================
const CONFIG = {
  // Links (or IDs) of each team member's spreadsheet
  SOURCE_SPREADSHEETS: [
    'https://docs.google.com/spreadsheets/d/1kquu1mzvaPKh5ZL8jNuE_3BByrFXnXccOUVuxLEus5I/edit', // Léo
    'https://docs.google.com/spreadsheets/d/1V0CgKXDgI1MZpUwT4MCcjBeqspoX2OLsze60JnUPW2s/edit', // Pietro
    'https://docs.google.com/spreadsheets/d/1QKGe30SNYngzNb-45eYqwIfU37WPiT2FUqNn9BQ4eeI/edit', // Polly
    // 'https://docs.google.com/spreadsheets/d/1KX6OB50_6HVqAwaNlDVwfHTJgKhUFAasnqYgpQARu2E/edit', // Garry
    // 'https://docs.google.com/spreadsheets/d/1j1XS1EuSRngd9GKzW6wJc-ofdQxPcVzgQDtLnvRvKhc/edit', // Steph
    // '' // Neil
    'https://docs.google.com/spreadsheets/d/1pQ04kLkCLxvwSpCYNrWPmmVWI5Fdc9F9lbv_Um8Msw4/edit', // Hannah

  ],

  // Tab to read in each source spreadsheet
  SOURCE_TAB_NAME: 'Latest',

  // Columns to read from the sources (matched on row 1 of the "Latest" tab).
  // With a template, their position comes from the template's header row.
  // Without a template, they appear in this order.
  COLUMNS: [
    'OpportunitySfId',
    'Last SC Update',
    'SC Status',
    'SC Product',
    'SC Notes',
    'SC Possible Implementation Risks',
  ],

  // Adds a column with the source spreadsheet name (e.g. the presales owner)
  ADD_SOURCE_COLUMN: false,
  SOURCE_COLUMN_NAME: 'Source',

  // Columns (from COLUMNS) to break down in the email: number of opportunities per value
  STATS_COLUMNS: ['SC Product', 'SC Status'],

  // Stats columns holding several comma-separated values: each value is counted separately
  // (an opportunity with "Screening, Monitoring" counts once for each product)
  STATS_MULTI_VALUE_COLUMNS: ['SC Product'],

  // Spreadsheet where the weekly tabs are created
  DESTINATION_SPREADSHEET: 'https://docs.google.com/spreadsheets/d/17e3u-3zcIbcP64wJLTtqHkXx6_xMBpFmzXc5NN7I0ZY/edit',

  // Tab in the destination spreadsheet used as the model for each weekly tab.
  // Row 1 = headers (decides column order), row 2 = style for every data row
  // and formulas for the non-data columns.
  // Set to '' to disable (plain tab with bold header instead).
  TEMPLATE_TAB_NAME: 'Template',

  // Tab always holding a copy of the most recent run (same tab is reused every week,
  // so links and formulas pointing at it keep working). Set to '' to disable.
  LATEST_TAB_NAME: 'Latest',

  // Email
  EMAIL_RECIPIENTS: ['leo.benoist@complyadvantage.com'],
  EMAIL_SUBJECT_PREFIX: 'Weekly opportunity consolidation',

  // Weekly trigger (used by createWeeklyTrigger)
  TRIGGER_DAY: ScriptApp.WeekDay.MONDAY,
  TRIGGER_HOUR: 7, // 7am, in the script's time zone
};
// ====================================================================


/**
 * Main function: run manually or via the weekly trigger.
 */
function consolidateOpportunities() {
  validateConfig_();

  const tz = Session.getScriptTimeZone();
  const tabName = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');

  const outputHeader = CONFIG.COLUMNS.slice();
  if (CONFIG.ADD_SOURCE_COLUMN) outputHeader.push(CONFIG.SOURCE_COLUMN_NAME);

  const mergedRows = [];
  const report = [];

  CONFIG.SOURCE_SPREADSHEETS.forEach(function (ref) {
    let name = ref;
    let url = ref.indexOf('http') === 0 ? ref : '';

    try {
      const ss = openSpreadsheet_(ref);
      name = ss.getName();
      url = ss.getUrl();

      const sheet = ss.getSheetByName(CONFIG.SOURCE_TAB_NAME);
      if (!sheet) throw new Error('Tab "' + CONFIG.SOURCE_TAB_NAME + '" not found');

      const values = sheet.getDataRange().getValues();
      if (values.length < 2) {
        report.push({ name: name, url: url, count: 0, status: 'No data rows' });
        return;
      }

      const headerIndex = buildHeaderIndex_(values[0]);
      const missing = CONFIG.COLUMNS.filter(function (col) {
        return headerIndex[normalize_(col)] === undefined;
      });

      let count = 0;
      for (let i = 1; i < values.length; i++) {
        const src = values[i];
        if (isEmptyRow_(src)) continue;

        const out = CONFIG.COLUMNS.map(function (col) {
          const idx = headerIndex[normalize_(col)];
          return idx === undefined ? '' : src[idx];
        });
        if (CONFIG.ADD_SOURCE_COLUMN) out.push(name);

        mergedRows.push(out);
        count++;
      }

      report.push({
        name: name,
        url: url,
        count: count,
        status: missing.length ? 'Missing columns: ' + missing.join(', ') : 'OK',
      });
    } catch (e) {
      report.push({ name: name, url: url, count: 0, status: 'Error: ' + e.message });
    }
  });

  // ---- Write the output tab ----
  const dest = openSpreadsheet_(CONFIG.DESTINATION_SPREADSHEET);
  const prepared = prepareOutputSheet_(dest, tabName);
  const outSheet = prepared.sheet;
  const layoutWarnings = [];

  if (prepared.fromTemplate) {
    writeWithTemplate_(outSheet, outputHeader, mergedRows, layoutWarnings);
  } else {
    writePlain_(outSheet, outputHeader, mergedRows);
  }

  const tabLink = dest.getUrl() + '#gid=' + outSheet.getSheetId();

  // ---- Refresh the "Latest" tab with a copy of today's tab ----
  const latestSheet = updateLatestTab_(dest, outSheet);
  const latestLink = latestSheet ? dest.getUrl() + '#gid=' + latestSheet.getSheetId() : '';

  // ---- Send the email ----
  const stats = computeStats_(mergedRows);
  sendReportEmail_(tabName, tabLink, mergedRows.length, report, layoutWarnings, stats, latestLink);
}


/**
 * Copies today's tab into the "Latest" tab.
 * The Latest tab is cleared and refilled rather than deleted, so its link (gid)
 * and any formula or IMPORTRANGE pointing at it keep working.
 * Placed first, before today's dated tab.
 */
function updateLatestTab_(dest, sourceSheet) {
  const name = CONFIG.LATEST_TAB_NAME;
  if (!name) return null;

  let latest = dest.getSheetByName(name);
  if (!latest) {
    latest = dest.insertSheet(name);
  } else {
    if (latest.getFilter()) latest.getFilter().remove();
    latest.clear(); // contents + formatting
    latest.clearConditionalFormatRules();
    latest.getRange(1, 1, latest.getMaxRows(), latest.getMaxColumns()).clearDataValidations();
  }

  const rows = sourceSheet.getMaxRows();
  const cols = sourceSheet.getMaxColumns();
  ensureSize_(latest, rows, cols);

  const src = sourceSheet.getRange(1, 1, rows, cols);
  const target = latest.getRange(1, 1, rows, cols);
  src.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_NORMAL, false);        // values, formulas, formats, rules
  src.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_COLUMN_WIDTHS, false);

  latest.setFrozenRows(sourceSheet.getFrozenRows());
  latest.setFrozenColumns(sourceSheet.getFrozenColumns());

  const filter = sourceSheet.getFilter();
  if (filter) latest.getRange(filter.getRange().getA1Notation()).createFilter();

  dest.setActiveSheet(latest);
  dest.moveActiveSheet(1);
  return latest;
}


/**
 * Counts opportunities per value for each column in CONFIG.STATS_COLUMNS.
 * Returns [{ column, found, entries: [[value, count], ...] }], sorted by count (desc).
 */
function computeStats_(rows) {
  return (CONFIG.STATS_COLUMNS || []).map(function (col) {
    let idx = -1;
    CONFIG.COLUMNS.forEach(function (c, i) {
      if (idx === -1 && normalize_(c) === normalize_(col)) idx = i;
    });

    const multi = (CONFIG.STATS_MULTI_VALUE_COLUMNS || []).some(function (m) {
      return normalize_(m) === normalize_(col);
    });

    const counts = {};
    if (idx !== -1) {
      rows.forEach(function (r) {
        const raw = r[idx];
        const value = (raw === null || raw === undefined) ? '' : String(raw).trim();

        let keys = multi
          ? value.split(',').map(function (v) { return v.trim(); }).filter(function (v) { return v; })
          : (value ? [value] : []);
        if (!keys.length) keys = ['(blank)'];

        // Count each value once per opportunity, even if repeated in the cell
        keys.filter(function (k, i) { return keys.indexOf(k) === i; }).forEach(function (k) {
          counts[k] = (counts[k] || 0) + 1;
        });
      });
    }

    const entries = Object.keys(counts)
      .map(function (k) { return [k, counts[k]]; })
      .sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0]); });

    return { column: col, found: idx !== -1, multi: multi, entries: entries };
  });
}


/**
 * Run ONCE to schedule consolidateOpportunities every week.
 * Re-running it replaces the existing trigger (no duplicates).
 */
function createWeeklyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'consolidateOpportunities') ScriptApp.deleteTrigger(t);
  });

  ScriptApp.newTrigger('consolidateOpportunities')
    .timeBased()
    .onWeekDay(CONFIG.TRIGGER_DAY)
    .atHour(CONFIG.TRIGGER_HOUR)
    .create();
}


// ============================== WRITING ==============================

/**
 * Creates today's tab: a copy of the template tab if configured,
 * otherwise a blank tab. Any existing tab with the same name is replaced.
 * The new tab is placed first.
 */
function prepareOutputSheet_(dest, tabName) {
  const existing = dest.getSheetByName(tabName);
  if (existing) dest.deleteSheet(existing);

  const template = CONFIG.TEMPLATE_TAB_NAME
    ? dest.getSheetByName(CONFIG.TEMPLATE_TAB_NAME)
    : null;
  if (CONFIG.TEMPLATE_TAB_NAME && !template) {
    throw new Error('Template tab "' + CONFIG.TEMPLATE_TAB_NAME + '" not found in destination spreadsheet');
  }

  let sheet;
  if (template) {
    sheet = template.copyTo(dest).setName(tabName);
    if (sheet.isSheetHidden()) sheet.showSheet();
  } else {
    sheet = dest.insertSheet(tabName);
  }

  dest.setActiveSheet(sheet);
  dest.moveActiveSheet(1);
  return { sheet: sheet, fromTemplate: !!template };
}

/**
 * Writes the data into a copy of the template.
 * - Template columns whose header is in outputHeader are data columns.
 * - Every other template column keeps its header, and its row 2 formula
 *   is copied down to every data row.
 * - Data columns missing from the template are added at the right end.
 */
function writeWithTemplate_(sheet, outputHeader, rows, warnings) {
  const templateWidth = Math.max(sheet.getLastColumn(), 1);
  const templateHeader = sheet.getRange(1, 1, 1, templateWidth).getValues()[0];
  const templateIndex = buildHeaderIndex_(templateHeader);

  // Column position (1-based) of each data column
  let nextFree = templateWidth + 1;
  const dataPos = outputHeader.map(function (h) {
    const idx = templateIndex[normalize_(h)];
    if (idx !== undefined) return idx + 1;
    warnings.push('Column "' + h + '" is not in the template: added at the end.');
    return nextFree++;
  });

  const totalCols = nextFree - 1;
  ensureSize_(sheet, Math.max(rows.length + 1, 2), totalCols);

  const isData = {};
  dataPos.forEach(function (c) { isData[c] = true; });
  const formulaCols = [];
  for (let c = 1; c <= templateWidth; c++) {
    if (!isData[c]) formulaCols.push(c);
  }

  // 1. Clear sample content: data columns from row 2, formula columns from row 3
  const maxRows = sheet.getMaxRows();
  dataPos.forEach(function (c) {
    if (maxRows > 1) sheet.getRange(2, c, maxRows - 1, 1).clearContent();
  });
  formulaCols.forEach(function (c) {
    if (maxRows > 2) sheet.getRange(3, c, maxRows - 2, 1).clearContent();
  });

  // 2. Apply the style of row 2 to every data row
  if (rows.length > 1) {
    sheet.getRange(2, 1, 1, totalCols).copyTo(
      sheet.getRange(3, 1, rows.length - 1, totalCols),
      SpreadsheetApp.CopyPasteType.PASTE_FORMAT,
      false
    );
  }

  // 3. Copy each template formula down (relative references adjust automatically)
  formulaCols.forEach(function (c) {
    const cell = sheet.getRange(2, c);
    if (rows.length === 0) {
      cell.clearContent();
    } else if (rows.length > 1) {
      cell.copyTo(
        sheet.getRange(3, c, rows.length - 1, 1),
        SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
        false
      );
    }
  });

  // 4. Write the data, one column at a time (values only, the formatting is kept)
  dataPos.forEach(function (c, j) {
    const colValues = [[outputHeader[j]]].concat(rows.map(function (r) { return [r[j]]; }));
    sheet.getRange(1, c, colValues.length, 1).setValues(colValues);
  });
}

/** Plain output when no template is configured. */
function writePlain_(sheet, outputHeader, rows) {
  const data = [outputHeader].concat(rows);
  ensureSize_(sheet, data.length, outputHeader.length);
  sheet.getRange(1, 1, data.length, outputHeader.length).setValues(data);
  sheet.getRange(1, 1, 1, outputHeader.length).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, outputHeader.length);
}


// ============================== HELPERS ==============================

/** Adds rows/columns if the sheet is too small for the data. */
function ensureSize_(sheet, rows, cols) {
  if (sheet.getMaxRows() < rows) {
    sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  }
  if (sheet.getMaxColumns() < cols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
  }
}

function openSpreadsheet_(ref) {
  return ref.indexOf('/') !== -1 ? SpreadsheetApp.openByUrl(ref) : SpreadsheetApp.openById(ref);
}

function normalize_(value) {
  return String(value).trim().toLowerCase();
}

function buildHeaderIndex_(headerRow) {
  const index = {};
  headerRow.forEach(function (h, i) {
    const key = normalize_(h);
    if (key && index[key] === undefined) index[key] = i; // first occurrence wins
  });
  return index;
}

function isEmptyRow_(row) {
  return row.every(function (v) { return v === '' || v === null; });
}

function escapeHtml_(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sendReportEmail_(tabName, tabLink, totalRows, report, warnings, stats, latestLink) {
  warnings = warnings || [];
  stats = stats || [];

  const cellStyle = 'padding:4px 8px;border:1px solid #ddd;';
  const statsHtml = stats.map(function (s) {
    if (!s.found) {
      return '<td style="vertical-align:top;padding-right:24px;color:#b42318;">Column "' +
        escapeHtml_(s.column) + '" is not in COLUMNS.</td>';
    }
    const body = s.entries.map(function (e) {
      return '<tr><td style="' + cellStyle + '">' + escapeHtml_(e[0]) + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;">' + e[1] + '</td></tr>';
    }).join('');
    return '<td style="vertical-align:top;padding-right:24px;">' +
      '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;">' +
      '<tr style="background:#f2f2f2;"><th style="' + cellStyle + '">' + escapeHtml_(s.column) + '</th>' +
      '<th style="' + cellStyle + '">Opportunities</th></tr>' + body + '</table>' +
      (s.multi
        ? '<div style="font-family:Arial,sans-serif;font-size:11px;color:#666;margin-top:4px;">' +
          'Multi-value: an opportunity can count in several rows.</div>'
        : '') +
      '</td>';
  }).join('');
  const statsBlock = stats.length
    ? '<h3 style="font-family:Arial,sans-serif;">Breakdown</h3><table><tr>' + statsHtml + '</tr></table>'
    : '';

  const statsPlain = stats.map(function (s) {
    if (!s.found) return s.column + ': column not in COLUMNS';
    return s.column + ':\n' + s.entries.map(function (e) { return '  - ' + e[0] + ': ' + e[1]; }).join('\n');
  }).join('\n\n');
  const hasIssues = warnings.length > 0 || report.some(function (r) { return r.status !== 'OK'; });
  const subject = CONFIG.EMAIL_SUBJECT_PREFIX + ' – ' + tabName + (hasIssues ? ' (with warnings)' : '');

  const rowsHtml = report.map(function (r) {
    const nameCell = r.url
      ? '<a href="' + escapeHtml_(r.url) + '">' + escapeHtml_(r.name) + '</a>'
      : escapeHtml_(r.name);
    const color = r.status === 'OK' ? '#1a7f37' : '#b42318';
    return '<tr>' +
      '<td style="padding:4px 8px;border:1px solid #ddd;">' + nameCell + '</td>' +
      '<td style="padding:4px 8px;border:1px solid #ddd;text-align:right;">' + r.count + '</td>' +
      '<td style="padding:4px 8px;border:1px solid #ddd;color:' + color + ';">' + escapeHtml_(r.status) + '</td>' +
      '</tr>';
  }).join('');

  const warningsHtml = warnings.length
    ? '<p style="color:#b42318;"><b>Template warnings:</b><br>' +
      warnings.map(escapeHtml_).join('<br>') + '</p>'
    : '';

  const htmlBody =
    '<p>Hello,</p>' +
    '<p>The weekly opportunity consolidation is ready: ' +
    '<a href="' + escapeHtml_(tabLink) + '"><b>' + escapeHtml_(tabName) + '</b></a> ' +
    '</p>' +
    (latestLink
      ? '<p>Always-current view: <a href="' + escapeHtml_(latestLink) + '">' +
        escapeHtml_(CONFIG.LATEST_TAB_NAME) + '</a></p>'
      : '') +
    '<p style="font-family:Arial,sans-serif;font-size:16px;"><b>Total opportunities: ' + totalRows + '</b></p>' +
    statsBlock +
    '<h3 style="font-family:Arial,sans-serif;">Sources</h3>' +
    '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;">' +
    '<tr style="background:#f2f2f2;">' +
    '<th style="padding:4px 8px;border:1px solid #ddd;">Source</th>' +
    '<th style="padding:4px 8px;border:1px solid #ddd;">Rows</th>' +
    '<th style="padding:4px 8px;border:1px solid #ddd;">Status</th>' +
    '</tr>' + rowsHtml + '</table>' +
    warningsHtml;

  const plainBody =
    'Weekly opportunity consolidation ready: ' + tabLink + '\n' +
    (latestLink ? 'Always-current view (' + CONFIG.LATEST_TAB_NAME + '): ' + latestLink + '\n' : '') +
    'Total opportunities: ' + totalRows + '\n\n' +
    (statsPlain ? statsPlain + '\n\n' : '') +
    'Sources:\n' +
    report.map(function (r) { return '- ' + r.name + ': ' + r.count + ' rows (' + r.status + ')'; }).join('\n') +
    (warnings.length ? '\n\nTemplate warnings:\n- ' + warnings.join('\n- ') : '');

  MailApp.sendEmail({
    to: CONFIG.EMAIL_RECIPIENTS.join(','),
    subject: subject,
    body: plainBody,
    htmlBody: htmlBody,
  });
}

function validateConfig_() {
  if (!CONFIG.SOURCE_SPREADSHEETS.length) throw new Error('CONFIG.SOURCE_SPREADSHEETS is empty');
  if (!CONFIG.COLUMNS.length) throw new Error('CONFIG.COLUMNS is empty');
  if (!CONFIG.DESTINATION_SPREADSHEET) throw new Error('CONFIG.DESTINATION_SPREADSHEET is missing');
  if (!CONFIG.EMAIL_RECIPIENTS.length) throw new Error('CONFIG.EMAIL_RECIPIENTS is empty');
}
