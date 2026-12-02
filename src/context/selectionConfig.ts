// Selection unification flag — per-deploy reversible switch.
// When true, all views route selection through SelectionContext (unified path).
// When false, they fall back to the legacy PlayerContext.handleTrackClick path.
// Delete this flag and the false branch after one release with no regressions.
// See V1 Migration: Unify Selection System.
export const USE_UNIFIED_SELECTION = true;
