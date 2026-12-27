// Whether the launcher may ask its one question about performance reports
// now. Kept free of imports so the tests can load it directly.
export function shouldAskForReports(s: {
  available: boolean
  answer: string
  firstRunPending: boolean
  processActive: boolean
  dialogOpen: boolean
}): boolean {
  return s.available && s.answer === 'unasked' && !s.firstRunPending && !s.processActive && !s.dialogOpen
}
