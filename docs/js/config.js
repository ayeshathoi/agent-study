// Study configuration. Edit before deployment; everything in this folder is public on GitHub Pages.
window.STUDY_CONFIG = {
  studyName: "Cloud Permissions Developer Study",
  // Deployed Google Apps Script web app URL (ends in /exec). See README, step 2.
  backendUrl: "https://script.google.com/macros/s/REPLACE_WITH_DEPLOYMENT_ID/exec",
  contactEmail: "amostofa@umass.edu",
  payment: "[amount]",
  paymentDetails: "[Payment method and timing.]",
  piEmail: "[PI e-mail]",                              // Dr. Pubali Datta
  hrpoContact: "(413) 545-3428 or [HRPO e-mail]",      // UMass Amherst Human Research Protection Office
  endDate: "[end date]",                               // until when participants are asked not to share the purpose
  modelId: "[model ID]",
  minutes: 45,

  // Countries covered by the IRB protocol and the payment method (PS2).
  allowedCountries: ["United States", "Canada", "United Kingdom", "Germany", "India", "Bangladesh", "Other"],

  // Interaction tracing
  traceFlushMs: 15000,          // send queued events every 15 s and on every page change
  awayWarnSeconds: 10,          // remind the participant after this long away from a scenario page
  requireDesktop: true,         // block phones (the scenarios need a wide screen and a keyboard)

  // Data-quality minimums in seconds; set from the pilot. Faster pages are flagged, not blocked.
  minSeconds: { prescreenKnowledge: 8, task: 60 },
  mmPerPage: 5,                 // mental model questions per page (at most)
};
