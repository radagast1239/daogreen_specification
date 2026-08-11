import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { projectMarketScope } from "../../shared/marketScope.js";

/**
 * Materials this project may link for the first time.
 *
 * Kept deliberately separate from the global `state.materials` store: the
 * Materials page, quality report, global search and the frame constructor all
 * need the whole catalogue, and persisted project rows must keep resolving
 * against it. This list answers only "what may be picked next".
 *
 * The server derives availability from the stored project row, so the request
 * carries nothing but the project id. Re-keying on the saved market means a
 * committed switch invalidates the list instead of serving a stale one.
 */
export function useProjectAvailableMaterials(project) {
  const projectId = project?.id || "";
  const marketScope = project ? projectMarketScope(project) : "";
  const [materials, setMaterials] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // False until a response for the current project/market has landed, so a
  // caller can keep showing the full catalogue instead of an empty list.
  const [ready, setReady] = useState(false);
  // Guards against an out-of-order response overwriting a newer one.
  const requestSeq = useRef(0);

  const load = useCallback(() => {
    if (!projectId) {
      setMaterials([]);
      setReady(false);
      return Promise.resolve([]);
    }
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setLoading(true);
    return api
      .getProjectAvailableMaterials(projectId)
      .then((list) => {
        if (requestSeq.current !== seq) return materials;
        const next = Array.isArray(list) ? list : [];
        setMaterials(next);
        setError(null);
        setReady(true);
        return next;
      })
      .catch((e) => {
        if (requestSeq.current === seq) setError(e);
        return [];
      })
      .finally(() => {
        if (requestSeq.current === seq) setLoading(false);
      });
    // `materials` is only read in the stale-response branch, which returns it
    // untouched; including it would refetch on every result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    // Never expose candidates fetched for the previous project market while
    // the authoritative response for the new saved market is in flight.
    setMaterials([]);
    setError(null);
    setReady(false);
    load();
  }, [load, marketScope]);

  return { materials, loading, error, ready, refresh: load };
}
