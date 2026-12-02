// Runs before the app bundle: apply saved language direction and UI zoom so
// the first paint is already correct. Kept out of index.html so the
// Content-Security-Policy can forbid inline scripts.
try {
  const savedLang = localStorage.getItem('sadda_language');
  if (savedLang === 'ar') {
    document.documentElement.lang = 'ar';
    document.documentElement.dir = 'rtl';
  }
  const savedZoom = localStorage.getItem('sadda_ui_zoom');
  if (savedZoom) {
    // Same 70–130 clamp as UIContext.setUiZoom, so first paint and the
    // React state agree on the zoom.
    const num = parseFloat(savedZoom);
    if (Number.isFinite(num)) {
      const clamped = Math.max(70, Math.min(130, Math.round(num)));
      document.documentElement.style.setProperty('--ui-zoom-scale', (clamped / 100).toString());
    }
  }
} catch {
  /* storage unavailable: defaults apply */
}

export {};
