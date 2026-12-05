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
};
