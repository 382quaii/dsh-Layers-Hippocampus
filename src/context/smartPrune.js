/**
 * v1.7.3 (module 1): PHYSICAL context pruning with pointers.
 *
 * The host's `compaction-basic` summarises old history with a MODEL CALL: it costs
 * tokens, it is slow, and its output is a lossy paraphrase that cannot be audited.
 * This module folds instead of summarising:
 *
 *   old turn (8 000 chars of tool output)
 *     → `[System: 此段包含 N 轮关于 [tag] 的细节，已折叠。原文 ID: ev_xxx。若需要，请使用 recall 工具检索。]`
 *
 * The original bytes are untouched in the raw log and still reachable through
 * `deep_raw` / `recall`, so folding is REVERSIBLE in a way a summary is not. Nothing
 * here sends a request to a provider: the only thing it spends is CPU.
 *
 * Invariants (a violation corrupts the conversation, so they are enforced here):
 *   - a node is replaced ON THE SURFACE ONLY: the log keeps the original event and a
 *     `compaction/prune` record explains what was shadowed and why;
 *   - `tool/call` nodes are never rewritten, so every surviving `tool/result` still
 *     has its call (and a folded result keeps its call id in the pointer context);
 *   - the most recent `keepRecentTurns` user turns are untouchable — the model must
 *     always see what was just asked;
 *   - the pointer is never empty: an empty replacement would look like the turn was
 *     deleted, which is exactly the failure mode this is meant to avoid.
 */

export const FOLD_MARKER = '[System: 此段包含';
/**
 * A 批 (2026-12-02): CONSTRAINT PINNING.
 *
 * Governance Decay (2026) measured what lossy compression does to safety rules: 0%
 * violations while the policy is visible in context, 30–59% once it is folded away.
 * A message carrying this marker is therefore never a fold candidate — the rule stays
 * verbatim for as long as the conversation lives, at the cost of its tokens.
 */
export const POLICY_MARKER = '[Hippocampus Policy]';

/** Drop every text that is one of OUR fold pointers (never feed them back to a model). */
export function stripFoldPointers(texts) {
  return (Array.isArray(texts) ? texts : []).filter(
    (text) => typeof text === 'string' && text.length > 0 && !text.startsWith(FOLD_MARKER) && !text.includes(FOLD_MARKER),
  );
}
/** Below this, folding a node saves nothing worth the risk. */
export const FOLD_MIN_CHARS = 1200;
/** Hard ceiling on how much one request may fold, so pruning cannot snowball. */
export const FOLD_MAX_NODES = 8;

/**
 * v1.9.4: MICRO-BLOCK AGGREGATION.
 *
 * `minChars` means "a single node this small is not worth folding" — which is true
 * per node and catastrophically wrong in aggregate. Fifty one-line turns never
 * produce a single 1200-char node, so they were NEVER folded, and a long chat of
 * short exchanges could sit at 80% forever with nothing eligible.
 *
 * A run of this many consecutive short nodes, holding at least this many tokens, is
 * folded as ONE block: the point is the count, not any individual message.
 */
export const FOLD_MICRO_COUNT = 50;
export const FOLD_MICRO_TOKENS = 2000;
/** Same chars-per-token estimate the single-node path uses for its bookkeeping. */
function tokensOfChars(chars) {
  return Math.ceil(Number(chars) / 4);
}

/** The plain text of one message (policy pinning needs to READ it, not measure it). */
function textOfMessage(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  return blocks
    .filter((block) => block && block.type === 'text')
    .map((block) => String(block.text ?? ''))
    .join('\n');
}

/**
 * The aggregate pointer. Wording is deliberately different from `foldPointer`: this
 * one stands for a BLOCK of turns, and saying "N 轮简短交互" is what tells a reader
 * (and a future model) that nothing was summarised — only shadowed.
 *
 * @param {{count: number, refs?: string[]}} input
 */
export function microPointer({ count = 0, refs = [] } = {}) {
  const turns = Math.max(0, Number(count) || 0);
  const ids = (Array.isArray(refs) ? refs : []).filter((ref) => typeof ref === 'string' && ref.length > 0);
  const ref = ids.length === 0 ? 'unknown' : ids.length === 1 ? ids[0] : `${ids[0]} … ${ids[ids.length - 1]}（共 ${ids.length} 条）`;
  return `${FOLD_MARKER} 此段包含 ${turns} 轮简短交互，已折叠。原文 ID: ${ref}]`;
}

/**
 * The pointer text. Kept deliberately short (≈120 chars): the whole point is that it
 * is much smaller than what it replaces.
 *
 * @param {{turns?: number, tags?: string[], eventId?: string|null, turnId?: string|null, tool?: string|null}} input
 */
export function foldPointer({ turns = 1, tags = [], eventId = null, turnId = null, tool = null } = {}) {
  const label = (Array.isArray(tags) ? tags : []).filter((tag) => typeof tag === 'string' && tag.length > 0).slice(0, 2);
  const topic = label.length > 0 ? label.map((tag) => `[${tag}]`).join('') : '[未标注]';
  const turnWord = Number(turns) > 1 ? `${Number(turns)} 轮` : '1 轮';
  const ref = eventId ? `ev_${String(eventId).replace(/^ev_/, '')}` : turnId ? `raw:${turnId}` : 'unknown';
  const toolHint = tool ? `（${tool} 的工具输出）` : '';
  return `${FOLD_MARKER}${turnWord}关于 ${topic} 的细节${toolHint}，已折叠。原文 ID: ${ref}。若需要，请使用 recall 工具检索。]`;
}

function textOfBlocks(content) {
  const blocks = Array.isArray(content) ? content : [];
  let total = 0;
  for (const block of blocks) {
    if (block && typeof block.text === 'string') total += block.text.length;
  }
  return total;
}

/** * v1.9.6: is this message already a FOLD POINTER rather than something a person said? * * This matters more than it looks. A pointer is written back as `user/message`, so * every later pass counted it as a user turn: the three most recent "user turns" * became three POINTERS, `protectedFrom` slid past the real messages, and the next * fold ate them -- which produced another pointer, and so on. That self-reinforcing * loop is what made folding look like it never stopped, and it is why the handoff * marker's `tailTurns` ended up carrying nothing but "此段已折叠" notices. */function isFoldPointer(message) {  const content = message?.content;  if (!Array.isArray(content)) return false;  return content.some(    (block) => block && typeof block.text === 'string' && block.text.startsWith(FOLD_MARKER),  );}function messageOf(session, seq) {
  try {
    const event = typeof session?.eventAt === 'function' ? session.eventAt(seq) : null;
    if (!event) return null;
    const message = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : null;
    return { event, message };
  } catch {
    return null;
  }
}

/**
 * v1.10.15: rebuild a replacement in the event's OWN data envelope.
 *
 * The host writes a `user/message` with the message as `data` itself, while
 * `assistant/message`, `system/message` and `tool/result` carry it under
 * `data.message`. Building every replacement as `{ message }` therefore produced a
 * user event whose `data.source` was missing: the log accepted the append but the
 * next read refused the whole session with `format v4 message requires a
 * producer-owned source kind` (2026-12-04, both 0fbccdef and 51c27b57). Preserve
 * the original envelope and change only `content`.
 */
function replacementData(data, message, content) {
  // v1.10.25: a replacement may INHERIT the envelope but must never inherit another
  // component's IDENTITY.
  //
  // 2026-12-06 field corruption (`compaction checkpoint has no matching
  // compaction/start`, session 0fbccdef…): the folded node at seq 5813 carried our
  // pointer text but the source of the checkpoint it replaced —
  // `{ kind:'compact-checkpoint', compactionId }`. The host requires that source kind to
  // sit INSIDE an open compaction transaction, so a fold that happens after
  // `compaction/end` makes the whole session unloadable.
  const pointerText = Array.isArray(content)
    ? content.map((block) => (block && typeof block === 'object' ? String(block.text ?? '') : '')).join('\n')
    : String(content ?? '');
  const sourceFor = (source) =>
    source && typeof source === 'object' && source.kind === 'compact-checkpoint'
      ? { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'folded', text: pointerText }] }
      : source;
  const base = data;
  if (base && typeof base === 'object' && !Array.isArray(base)) {
    const nested = base.message;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const next = { ...nested, content };
      if (nested.source !== undefined) next.source = sourceFor(nested.source);
      return { ...base, message: next };
    }
    const next = { ...base, content };
    if (base.source !== undefined) next.source = sourceFor(base.source);
    return next;
  }
  return { ...(message && typeof message === 'object' ? message : {}), content };
}


/**
 * Which surface nodes are eligible to be folded.
 *
 * Separated from the mutation so the decision is testable without a host session and
 * so the caller can log what WOULD happen at a dry run.
 *
 * @param {object} session host Session (`surface.nodes`, `eventAt`, `deriveEventMessage`)
 * @param {{keepRecentTurns?: number, minChars?: number, maxNodes?: number, describe?: Function}} options
 * @returns {{candidates: object[], protectedFrom: number|null, scanned: number}}
 */
export function planSmartPrune(session, options = {}) {
  const keepRecentTurns = Math.max(0, Number(options.keepRecentTurns ?? 3));
  const minChars = Math.max(0, Number(options.minChars ?? FOLD_MIN_CHARS));
  const maxNodes = Math.max(1, Number(options.maxNodes ?? FOLD_MAX_NODES));
  const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : [];

  // The keep-window is measured in USER turns, not nodes: one turn may be a dozen
  // tool results, and protecting only N nodes would fold the question itself.
  let protectedFrom = null;
  if (keepRecentTurns > 0) {
    let seen = 0;
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const node = messageOf(session, nodes[index]);
      if (!node) continue;
      // A fold pointer is not a turn a person took: counting it here slides the
      // protected window past the real messages and folds them next time.
      if (node.event?.type === 'user/message' && !isFoldPointer(node.message)) {
        seen += 1;
        if (seen >= keepRecentTurns) {
          protectedFrom = index;
          break;
        }
      }
    }
  }

  const candidates = [];
  const micro = [];
  const microCount = Math.max(2, Number(options.microCount ?? FOLD_MICRO_COUNT));
  const microTokens = Math.max(1, Number(options.microTokens ?? FOLD_MICRO_TOKENS));
  // A run accumulates consecutive SHORT nodes. Anything that is not a short foldable
  // node (a tool/call, a long node, an unreadable node) ends the run: "50 consecutive
  // short turns" must mean consecutive, or the pointer would claim a shape the
  // conversation never had.
  let run = null;
  const closeRun = () => {
    if (!run) return;
    if (run.seqs.length >= microCount && tokensOfChars(run.chars) >= microTokens) {
      micro.push({ kind: 'micro', seqs: [...run.seqs], refs: [...run.refs], chars: run.chars, turns: run.seqs.length });
    }
    run = null;
  };
  let scanned = 0;
  for (let index = 0; index < nodes.length; index += 1) {
    if (protectedFrom !== null && index >= protectedFrom) break;
    const seq = nodes[index];
    const found = messageOf(session, seq);
    if (!found) {
      closeRun();
      continue;
    }
    const { event, message } = found;
    scanned += 1;
    // A tool/call has no text and its pair must stay intact.
    if (event?.type === 'tool/call') {
      closeRun();
      continue;
    }
    if (!message || !Array.isArray(message.content)) {
      closeRun();
      continue;
    }
    // v1.12.5: a message carrying an attachment (image/file/office/audio/video) is
    // never folded — replacing its content with a pointer would drop the media from the
    // surface. Attachments are recorded in raw by descriptor, not by folding.
    const carriesAttachment =
      Array.isArray(message.content) &&
      message.content.some(
        (block) =>
          block &&
          typeof block === 'object' &&
          block.type &&
          !['text', 'tool_use', 'tool_result'].includes(block.type),
      );
    if (carriesAttachment) {
      closeRun();
      continue;
    }
    const chars = textOfBlocks(message.content);
    // A batch: CONSTRAINT PINNING — a message carrying the policy marker is never
    // folded, and it also BREAKS the aggregate run so it cannot be swallowed by a
    // micro-pointer either.
    if (textOfMessage(message).includes(POLICY_MARKER)) {
      closeRun();
      continue;
    }
    const alreadyMicro = isFoldPointer(message);
    if (alreadyMicro) {
      closeRun();
      continue;
    }
    if (chars < minChars) {
      // SHORT node: the aggregate path is the only one that can ever fold it.
      if (!run) run = { seqs: [], refs: [], chars: 0 };
      run.seqs.push(seq);
      run.chars += chars;
      const describedRun = typeof options.describe === 'function' ? options.describe({ seq, event, message, chars }) : null;
      run.refs.push(describedRun?.eventId ?? describedRun?.turnId ?? `seq:${seq}`);
      continue;
    }
    closeRun();
    const event_ = event;
    const described = typeof options.describe === 'function' ? options.describe({ seq, event: event_, message, chars }) : null;
    candidates.push({
      kind: 'single',
      seq,
      type: event_?.type ?? 'user/message',
      chars,
      eventId: described?.eventId ?? null,
      turnId: described?.turnId ?? null,
      tags: Array.isArray(described?.tags) ? described.tags : [],
      tool: typeof described?.tool === 'string' ? described.tool : event_?.data?.name ?? null,
      message,
      // v1.10.15: the replace must rebuild the event's OWN data shape, not a generic
      // `{...data, message}` — `user/message` carries the message as `data` itself.
      data: event_?.data ?? null,
    });
    if (candidates.length >= maxNodes) break;
  }
  closeRun();
  // Largest first: folding big nodes is where the tokens are, and folding many small
  // ones costs more surface churn for the same saving.
  candidates.sort((left, right) => right.chars - left.chars);
  // Micro groups ride ALONGSIDE the per-node budget: one aggregate replaces 50 nodes
  // for the price of one replacement, so it does not compete with `maxNodes`.
  return { candidates, micro, protectedFrom, scanned, microCount, microTokens };
}

/**
 * Apply the plan. One node at a time, each through the host's surface-replace
 * protocol; a failure on one node never aborts the rest (pruning is best-effort,
 * whereas a half-written surface would be corruption).
 *
 * @returns {{folded:number, charsBefore:number, charsAfter:number, pointers:object[], failed:string|null, scanned:number}}
 */
export function smartPruneSession(session, options = {}) {
  const report = { folded: 0, charsBefore: 0, charsAfter: 0, pointers: [], failed: null, scanned: 0 };
  if (!session || typeof session.append !== 'function') return report;
  let plan;
  try {
    plan = planSmartPrune(session, options);
  } catch (error) {
    report.failed = error?.message ?? String(error);
    return report;
  }
  report.scanned = plan.scanned;
  report.microGroups = 0;

  // ---- micro-block aggregation (v1.9.4) ----------------------------------
  // ONE replacement covering the whole run: the surface op takes a seq RANGE, and
  // using it (rather than 50 single-node replacements) is what keeps the pointer
  // count from growing with the conversation length.
  for (const group of Array.isArray(plan.micro) ? plan.micro : []) {
    const pointer = microPointer({ count: group.turns, refs: group.refs });
    const first = Math.min(...group.seqs);
    const last = Math.max(...group.seqs);
    // The aggregate is written back as a `user/message`; anchor it to the first real
    // user turn it shadows so the event carries a producer-owned source (v1.10.15).
    const anchorSeq = group.seqs.find((seq) => {
      const found = messageOf(session, seq);
      return found?.event?.type === 'user/message' && found.message !== null && found.message !== undefined;
    });
    if (anchorSeq === undefined) {
      report.failed = 'micro group has no user/message anchor';
      continue;
    }
    const anchor = messageOf(session, anchorSeq);
    try {
      session.append('compaction/prune', {
        shadowedRange: { start: first, end: last },
        shadowedSeqs: [...group.seqs],
        shadowedTokenCount: tokensOfChars(group.chars),
        reason: 'hippocampus:micro-block-aggregate',
        pointer,
      });
      session.append(
        'user/message',
        replacementData(anchor.event?.data, anchor.message, [{ type: 'text', text: pointer }]),
        { surfaceOp: { op: 'replace', startSeq: first, endSeq: last }, sourceEventSeqs: [...group.seqs] },
      );
      report.folded += group.seqs.length;
      report.microGroups += 1;
      report.charsBefore += group.chars;
      report.charsAfter += pointer.length;
      report.pointers.push({
        micro: true,
        count: group.seqs.length,
        seqs: [...group.seqs],
        chars: group.chars,
        tokens: tokensOfChars(group.chars),
        pointer,
      });
    } catch (error) {
      report.failed = error?.message ?? String(error);
    }
  }

  const tagCount = Math.max(1, Number(options.turnsPerPointer ?? 1));
  // v1.10.18 —— `assistant/message` 也能折，但**不能带 `sourceEventSeqs`**。
  //
  // v1.10.15 的结论要收窄：宿主的禁令是 `assertSourceEventReferences` 里那一条——
  // “assistant/message … cannot carry sourceEventSeqs”，不是“不能 replace”。
  // 只改 content、不带 sourceEventSeqs 的替换在类型上（`SurfaceIntent`）是允许的。
  // 所以：`system/message` 永远跳过（编码器校验那条禁线），`assistant/message` 由
  // `options.includeAssistant` 决定，且替换时省略 sourceEventSeqs。
  // 默认关：先小范围实测，再决定是否改成默认开。
  const includeAssistant = options.includeAssistant === true;
  for (const candidate of plan.candidates) {
    if (candidate.type === 'system/message') continue;
    if (candidate.type === 'assistant/message' && !includeAssistant) continue;
    const pointer = foldPointer({
      turns: tagCount,
      tags: candidate.tags,
      eventId: candidate.eventId,
      turnId: candidate.turnId,
      tool: candidate.tool,
    });
    const content = [{ type: 'text', text: pointer }];
    try {
      session.append('compaction/prune', {
        shadowedRange: { start: candidate.seq, end: candidate.seq },
        shadowedSeqs: [candidate.seq],
        shadowedTokenCount: Math.ceil(candidate.chars / 4),
        reason: 'hippocampus:smart-context-prune',
        pointer,
      });
      const intent = { surfaceOp: { op: 'replace', startSeq: candidate.seq, endSeq: candidate.seq } };
      // 宿主的类型契约：assistant/message 不能携带 sourceEventSeqs（见上）。
      if (candidate.type !== 'assistant/message') intent.sourceEventSeqs = [candidate.seq];
      session.append(
        candidate.type,
        { ...replacementData(candidate.data, candidate.message, content), ...(options.eventData?.(candidate) ?? {}) },
        intent,
      );
      report.folded += 1;
      report.charsBefore += candidate.chars;
      report.charsAfter += pointer.length;
      report.pointers.push({ seq: candidate.seq, eventId: candidate.eventId, chars: candidate.chars, pointer });
    } catch (error) {
      report.failed = error?.message ?? String(error);
    }
  }
  return report;
}
