function positiveRevision(value) {
  const revision = Number(value);
  return Number.isInteger(revision) && revision > 0 ? revision : 0;
}

/**
 * Serialize writes per key while keeping revision provenance local to the
 * write chain. Observed GET revisions are deliberately not consulted here.
 */
export function createRevisionWriteQueue({
  getBasisRevision = () => 0,
  getSameSessionRevision = () => 0,
  onSuccess,
  onError,
} = {}) {
  const chains = new Map();

  function run(key, sender, {
    basisRevision,
    allowSameSessionHandoff = false,
  } = {}) {
    const capturedBasis = positiveRevision(basisRevision) || positiveRevision(getBasisRevision(key)) || 1;
    let chain = chains.get(key);
    if (!chain) {
      chain = { tail: Promise.resolve(), revision: 0 };
      chains.set(key, chain);
    }

    const previous = chain.tail;
    const task = previous.catch(() => undefined).then(async () => {
      const inheritedRevision = allowSameSessionHandoff
        ? Math.max(
            positiveRevision(chain.revision),
            positiveRevision(getSameSessionRevision(key)),
          )
        : 0;
      const expectedRevision = Math.max(capturedBasis, inheritedRevision);

      try {
        const result = await sender(expectedRevision);
        const resultingRevision = positiveRevision(result?.revision);
        if (resultingRevision) {
          chain.revision = Math.max(positiveRevision(chain.revision), resultingRevision);
          onSuccess?.(result, key, resultingRevision);
        }
        return result;
      } catch (error) {
        onError?.(error, key);
        throw error;
      }
    });

    chain.tail = task;
    task.finally(() => {
      if (chains.get(key) === chain && chain.tail === task) chains.delete(key);
    }).catch(() => {});
    return task;
  }

  return {
    run,
    has: (key) => chains.has(key),
    size: () => chains.size,
  };
}
