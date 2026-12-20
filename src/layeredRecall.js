/**
 * v1.17.13 (O-2) — route memory_recall through the orchestrator's layered view.
 *
 * The orchestrator (dsh-layers-orchestrator) owns session → project → public
 * directories and merges them by priority (`recallView`). The hippocampus only
 * knows one directory at a time; when a layered view is active, recall asks the
 * view first. If it returns hits they are used (with the per-layer report,
 * including any layer errors); if it returns nothing or throws, the caller falls
 * back to the classic single-directory recall so existing data is never hidden.
 */

/**
 * @returns {Promise<null|{ok:true,hits:object[],total:number,byLayer:object,layers:object[],layerErrors?:object[],layersUsed:string[]}>}
 */
export async function recallViewIntoRuntime({ orchestrator, sessionId = null, query = {} } = {}) {
  if (!orchestrator || typeof orchestrator.recallView !== 'function') return null;
  const topK = Number.isInteger(query?.topK) && query.topK > 0 ? query.topK : 20;
  let raw;
  try {
    raw = await orchestrator.recallView({
      ...(sessionId ? { sessionId } : {}),
      query: {
        text: typeof query?.text === 'string' ? query.text : '',
        tags: Array.isArray(query?.tags) ? query.tags : [],
        topK,
      },
      topK,
    });
  } catch {
    return null;
  }
  if (!raw || raw.ok === false) return null;
  const hits = Array.isArray(raw.hits) ? raw.hits : [];
  if (hits.length === 0) return null; // zero layered hits → classic single-store recall decides
  const layers = (Array.isArray(raw.layers) ? raw.layers : []).map((entry) => ({
    layer: entry?.layer ?? null,
    hits: Number(entry?.hits) || 0,
    scanned: Number(entry?.scanned) || 0,
    error: entry?.error ? String(entry.error) : null,
  }));
  const result = {
    ok: true,
    hits,
    total: Number.isFinite(Number(raw.total)) ? Number(raw.total) : hits.length,
    byLayer: raw.byLayer ?? {},
    layers,
    layersUsed: layers.map((entry) => entry.layer).filter(Boolean),
  };
  const layerErrors = layers.filter((entry) => entry.error);
  if (layerErrors.length > 0) result.layerErrors = layerErrors;
  return result;
}
