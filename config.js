// Where the dashboard reads its data.
//
// GOOGLE_SHEET_ID: the long id in the Sheet's URL
//   https://docs.google.com/spreadsheets/d/<THIS PART>/edit
// The Sheet must be shared as "Anyone with the link can view".
// Leave it empty to read the local test workbook instead.
// The whole Sheet is downloaded as .xlsx each time the data loads.
window.MONITOR_CONFIG = {
  GOOGLE_SHEET_ID: '1FOrhcgDGuPIgQowaoYeDS3izkK2-2DaFmNRkTSpF1es',
  LOCAL_WORKBOOK: '../Morrowlane Performance Data.xlsx',
  // Tab names in the workbook / Sheet.
  TABS: {
    performance: 'Monthly Performance',
    activity: 'Coordinator Activity',
    monthly: 'Coordinator Monthly',
    goals: '2026 Goals',
  },
  // Reload from the Google Sheet this often (minutes). 0 = only on Refresh.
  AUTO_REFRESH_MINUTES: 5,
  // Give up on a load after this many seconds (the page keeps what it last showed).
  LOAD_TIMEOUT_SECONDS: 30,

  // The earlier leadership report that "Why do two reports show different numbers?"
  // reconciles. These figures come from that report, not from the workbook, so
  // review them when a new report goes out. Set to null to hide the comparison.
  LEADERSHIP_UPDATE: {
    name: 'September 4 leadership update',
    reportedCompletionRate: 93, // % the update called the year-to-date "completion rate"
    comparedTarget: 90,         // % target the update compared it with
    lastReviewed: '2026-12-05', // when these figures were last checked against the report
  },
};
