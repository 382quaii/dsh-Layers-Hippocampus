/**
 * v1.9.11 — the handoff notice, built from the INSTALLED Agent contract.
 *
 * 1.9.10 guessed the `agent.inject()` signature and mis-read its delivery semantics.
 * The installed sources settle both:
 *
 *   - `inject(message: UserMessage)` — ONE parameter, and it is a message OBJECT
 *     (`@deepseek-ai/dsh-agent/src/runtime-types.ts`, "Queue model-facing context for
 *     the next pre-step without waking the driver"). A bare string is not that shape;
 *     the ContentBlock[] fallback 1.9.10 tried is the LLM layer's shape, not the Agent's.
 *   - an IDLE driver never claims injected context: "idle drivers leave it pending
 *     until follow-up or steering wakes them". So "injected" does NOT mean "delivered",
 *     and treating the two as one signal produced the false `channel: 'none'`.
 *
 * The delivery rule that follows:
 *   running  -> inject()   (claimed at the next step boundary, no extra turn)
 *   idle     -> steer()    ("an idle driver starts a turn" — the message is delivered)
 *   unknown  -> inject()   (never summon a turn on a guess)
 *
 * Every outcome reports THREE independent facts instead of one: whether the call threw
 * (`injectThrew` + `error`), which method actually carried it (`channel`), and whether a
 * claim was observed (`claimed`, null until `agent/inbox/claimed` says otherwise).
 */

/** How long a notice may sit in the inbox before we call it "not observed". */
export const NOTICE_ID_PREFIX = 'hippocampus_notice_';

let noticeCounter = 0;

/**
 * Build the one message shape the Agent inbox accepts. Mirrors the shape the installed
 * `dsh-interaction-hub` hands to `agent.followup()` — built literally, no host import.
 *
 * @param {string} text
 * @param {{ id?: string, now?: number }} [options]
 */
export function buildNoticeMessage(text, { id = null, now = null } = {}) {
  noticeCounter += 1;
  const stamp = Number.isFinite(now) ? now : Date.now();
  const messageId = typeof id === 'string' && id.length > 0 ? id : `${NOTICE_ID_PREFIX}${stamp}_${noticeCounter}`;
  return {
    id: messageId,
    role: 'user',
    content: [{ type: 'text', text: String(text ?? '') }],
    source: { kind: 'user' },
  };
}

function statusOf(agent) {
  try {
    const status = agent?.status;
    return status === 'running' || status === 'idle' ? status : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Deliver one notice and report what actually happened.
 *
 * Never throws: a notice is best-effort narration, and a failed narration must not
 * fail the handoff that produced it.
 *
 * @param {object|null} agent
 * @param {string} text
 * @param {{ now?: number, id?: string }} [options]
 * @returns {{ sent: boolean, channel: 'inject'|'steer'|'none', injectThrew: boolean,
 *             error: string|null, messageId: string|null, method: string|null, status: string }}
 */
export function deliverNotice(agent, text, { now = null, id = null } = {}) {
  const message = buildNoticeMessage(text, { id, now });
  const status = statusOf(agent);
  const canInject = typeof agent?.inject === 'function';
  const canSteer = typeof agent?.steer === 'function';

  // Order matters: injecting into an idle driver leaves the message unclaimed forever.
  const preferred = status === 'idle' && canSteer ? 'steer' : canInject ? 'inject' : canSteer ? 'steer' : null;
  const order = preferred === 'inject' ? ['inject', 'steer'] : preferred === 'steer' ? ['steer', 'inject'] : [];

  let injectThrew = false;
  let error = null;
  for (const method of order) {
    if (typeof agent?.[method] !== 'function') continue;
    try {
      agent[method](message);
      return { sent: true, channel: method, injectThrew, error, messageId: message.id, method, status };
    } catch (caught) {
      // Only the throw that a caller can act on is reported; a missing method is not a throw.
      if (method === preferred) {
        injectThrew = true;
        error = `${caught?.name ?? 'Error'}: ${caught?.message ?? String(caught)}`.slice(0, 200);
      }
    }
  }

  return { sent: false, channel: 'none', injectThrew, error, messageId: message.id, method: null, status };
}
